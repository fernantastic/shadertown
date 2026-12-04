package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/bluesky-social/jetstream-spaces/appclient"
	js "github.com/bluesky-social/jetstream-spaces/jetstream"
)

const daemon = "http://127.0.0.1:3002"

var client = &http.Client{Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

type backend struct{ origin, secret string }

func (b backend) call(ctx context.Context, action string, body any, result any) error {
	data, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, "POST", b.origin+"/api/internal/jetstream/"+action, bytes.NewReader(data))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+b.secret)
	req.Header.Set("Content-Type", "application/json")
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return fmt.Errorf("%s returned %d", action, res.StatusCode)
	}
	if result == nil {
		_, err = io.Copy(io.Discard, res.Body)
		return err
	}
	return json.NewDecoder(res.Body).Decode(result)
}
func (b backend) ListManagedSpaces(ctx context.Context) ([]syntax.SpaceRef, error) {
	var refs []syntax.SpaceRef
	err := b.call(ctx, "catalogue", struct{}{}, &refs)
	return refs, err
}
func (b backend) Authorize(ctx context.Context, r appclient.AuthorizationRequest, respond func(appclient.Authorization) error) error {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	var proof struct {
		appclient.Authorization
		Error string
		Lease string
	}
	if err := b.call(ctx, "authorize", map[string]any{"space": r.Space, "excluded": r.ExcludeGrantIDs}, &proof); err != nil {
		return appclient.ErrUnavailable
	}
	switch proof.Error {
	case "SpaceNotManaged":
		return appclient.ErrSpaceNotManaged
	case "InsufficientScope":
		return appclient.ErrInsufficientScope
	case "NoEligibleGrant":
		return appclient.ErrNoEligibleGrant
	case "":
		if proof.Lease == "" || ctx.Err() != nil {
			return appclient.ErrUnavailable
		}
		err := respond(proof.Authorization)
		if releaseErr := b.call(ctx, "release", map[string]string{"lease": proof.Lease}, nil); releaseErr != nil {
			log.Print("authorization lease will expire")
		}
		return err
	default:
		return appclient.ErrUnavailable
	}
}

type status struct {
	ArchiveID, Phase, Cursor, Error string
	Account                         struct {
		Connected bool
		Error     string
	}
	Sources []struct {
		Space, Authorization, Error string
		Complete                    bool
	}
}

func statusPage(ctx context.Context, cursor string) (s status, err error) {
	endpoint := daemon + "/xrpc/network.bsky.jetstream.spaces.getStatus?limit=1000"
	if cursor != "" {
		endpoint += "&cursor=" + url.QueryEscape(cursor)
	}
	req, err := http.NewRequestWithContext(ctx, "GET", endpoint, nil)
	if err != nil {
		return s, err
	}
	res, err := client.Do(req)
	if err != nil {
		return s, err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return s, fmt.Errorf("daemon status %d", res.StatusCode)
	}
	err = json.NewDecoder(res.Body).Decode(&s)
	return s, err
}
func (b backend) readiness(ctx context.Context, stream *js.Client, archive string) error {
	var ready []string
	cursor := ""
	for stream.Stats().LiveConnected {
		s, err := statusPage(ctx, cursor)
		if err != nil {
			return err
		}
		if s.ArchiveID != archive {
			return errors.New("archive changed")
		}
		if s.Error != "" || !s.Account.Connected || s.Account.Error != "" {
			ready = nil
			break
		}
		for _, source := range s.Sources {
			if source.Complete && source.Error == "" && source.Authorization == "authorized" {
				ready = append(ready, source.Space)
			}
		}
		if s.Cursor == "" {
			break
		}
		if s.Cursor == cursor {
			return errors.New("repeated status cursor")
		}
		cursor = s.Cursor
	}
	return b.call(ctx, "ready", map[string]any{"archive": archive, "ready": ready}, nil)
}
func (b backend) project(ctx context.Context) error {
	s, err := statusPage(ctx, "")
	if err != nil {
		return err
	}
	if s.ArchiveID == "" {
		return errors.New("waiting for archive")
	}
	var cfg struct {
		Cursor                uint64
		Collection, SpaceType string
	}
	if err = b.call(ctx, "checkpoint", map[string]string{"archive": s.ArchiveID}, &cfg); err != nil {
		return err
	}
	stream, err := js.Subscribe(daemon, js.WithSpaces(), js.WithAfterSeq(cfg.Cursor), js.WithCollections([]string{cfg.Collection}), js.WithSpaceTypes([]string{cfg.SpaceType}))
	if err != nil {
		return err
	}
	defer stream.Close()
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	go func() {
		tick := time.NewTicker(15 * time.Second)
		defer tick.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
				if err := b.readiness(ctx, stream, s.ArchiveID); err != nil {
					log.Print(err)
					cancel()
					return
				}
			}
		}
	}()
	for batch, err := range stream.Events(ctx) {
		if err != nil {
			return err
		}
		events := batch.Events()
		for len(events) > 0 {
			n := min(len(events), 24)
			chunk := events[:n]
			events = events[n:]
			if err = b.call(ctx, "events", map[string]any{"archive": s.ArchiveID, "after": cfg.Cursor, "events": chunk}, nil); err != nil {
				return err
			}
			cfg.Cursor = chunk[n-1].Seq
		}
	}
	return ctx.Err()
}
func (b backend) discover(ctx context.Context, control *appclient.Client) {
	for ctx.Err() == nil {
		did, page := "", ""
		for ctx.Err() == nil {
			var next struct {
				DID, Page   string
				Added       []syntax.SpaceRef
				Unavailable bool
			}
			err := b.call(ctx, "discover", map[string]string{"did": did, "page": page}, &next)
			if err != nil {
				log.Print(err)
				break
			}
			if next.DID == "" {
				break
			}
			if next.DID < did || (next.DID == did && next.Page == page) {
				log.Print("invalid discovery cursor")
				break
			}
			if next.Unavailable {
				log.Print("studio discovery deferred for one grant")
			}
			for _, ref := range next.Added {
				if err := control.NotifySpaceAvailable(ctx, ref); err != nil {
					log.Print("catalogue hint deferred")
				}
			}
			did, page = next.DID, next.Page
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(time.Hour):
		}
	}
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer stop()
	b := backend{os.Getenv("APP_ORIGIN"), os.Getenv("JETSTREAM_BRIDGE_TOKEN")}
	u, err := url.Parse(b.origin)
	if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.Path != "" || b.secret == "" {
		log.Fatal("invalid bridge configuration")
	}
	brokerPath := os.Getenv("JETSTREAM_SPACES_BROKER_TOKEN_FILE")
	broker, err := os.ReadFile(brokerPath)
	if errors.Is(err, os.ErrNotExist) {
		raw := make([]byte, 32)
		if _, err := rand.Read(raw); err != nil {
			log.Fatal(err)
		}
		broker = []byte(hex.EncodeToString(raw))
		if err = os.WriteFile(brokerPath+".new", broker, 0600); err == nil {
			err = os.Rename(brokerPath+".new", brokerPath)
		}
	}
	if err != nil {
		log.Fatal(err)
	}
	control, err := appclient.New(appclient.Config{SyncURL: daemon, BrokerSecret: strings.TrimSpace(string(broker)), Backend: b})
	if err != nil {
		log.Fatal(err)
	}
	proc := exec.CommandContext(ctx, "jetstream-spaces")
	proc.Stdout = os.Stdout
	proc.Stderr = os.Stderr
	if err := proc.Start(); err != nil {
		log.Fatal(err)
	}
	defer proc.Process.Kill()
	go func() { err := proc.Wait(); log.Printf("daemon exited: %v", err); stop() }()
	go func() {
		if err := control.Run(ctx); err != nil {
			log.Print(err)
		}
		stop()
	}()
	go b.discover(ctx, control)
	for ctx.Err() == nil {
		if err := b.project(ctx); err != nil && ctx.Err() == nil {
			log.Print(err)
		}
		select {
		case <-ctx.Done():
		case <-time.After(5 * time.Second):
		}
	}
}
