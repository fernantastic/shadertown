export function enableShowcaseQueueDrag(
  body: HTMLTableSectionElement,
  keysForRow: (key: string) => Set<string>,
  moveEntries: (keys: Set<string>, boundary: number, focusKey?: string) => void,
): void {
  const scroll = body.closest<HTMLElement>(".export-table-scroll")!;
  let drag: {
    handle: HTMLButtonElement;
    pointer: number;
    key: string;
    keys: Set<string>;
    startX: number;
    startY: number;
    x: number;
    y: number;
    moved: boolean;
  } | undefined;
  let target: { row: HTMLTableRowElement; after: boolean } | undefined;
  let frame = 0;

  function highlight(row?: HTMLTableRowElement, after = false) {
    if (target?.row === row && target?.after === after) return;
    target?.row.classList.remove("showcase-drop-before", "showcase-drop-after");
    target = row ? { row, after } : undefined;
    row?.classList.add(after ? "showcase-drop-after" : "showcase-drop-before");
  }

  function updateTarget() {
    if (!drag) return;
    const row = document.elementFromPoint(drag.x, drag.y)?.closest<HTMLTableRowElement>("tr[data-queue-key]");
    if (!row || row.parentElement !== body || drag.keys.has(row.dataset.queueKey!)) {
      highlight();
      return;
    }
    const bounds = row.getBoundingClientRect();
    highlight(row, drag.y >= bounds.top + bounds.height / 2);
  }

  function tick() {
    if (!drag?.moved) return;
    const bounds = scroll.getBoundingClientRect();
    const edge = Math.min(36, bounds.height / 3);
    if (drag.x >= bounds.left && drag.x <= bounds.right) {
      if (drag.y < bounds.top + edge) scroll.scrollTop -= 8;
      if (drag.y > bounds.bottom - edge) scroll.scrollTop += 8;
    }
    updateTarget();
    frame = requestAnimationFrame(tick);
  }

  function finish(event: PointerEvent, commit: boolean) {
    if (!drag || drag.pointer !== event.pointerId) return;
    if (commit && drag.moved) {
      drag.x = event.clientX;
      drag.y = event.clientY;
      updateTarget();
    }
    const { handle, pointer, key, keys, moved } = drag;
    const destination = target;
    drag = undefined;
    cancelAnimationFrame(frame);
    highlight();
    body.classList.remove("showcase-queue-dragging");
    if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
    if (commit && moved && destination) {
      const index = destination.row.sectionRowIndex;
      moveEntries(keys, index + Number(destination.after), key);
    }
  }

  body.addEventListener("dragstart", event => event.preventDefault());
  body.addEventListener("pointerdown", event => {
    if (drag || !event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) return;
    const handle = event.target.closest<HTMLButtonElement>(".showcase-drag-handle");
    const key = handle?.closest("tr")?.dataset.queueKey;
    if (!handle || !key || handle.matches(":disabled")) return;
    handle.setPointerCapture(event.pointerId);
    drag = {
      handle, pointer: event.pointerId, key, keys: keysForRow(key),
      startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, moved: false,
    };
  });
  body.addEventListener("pointermove", event => {
    if (!drag || drag.pointer !== event.pointerId) return;
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (!drag.moved && Math.hypot(drag.x - drag.startX, drag.y - drag.startY) >= 4) {
      drag.moved = true;
      body.classList.add("showcase-queue-dragging");
      tick();
    }
  });
  body.addEventListener("pointerup", event => finish(event, true));
  body.addEventListener("pointercancel", event => finish(event, false));
  body.addEventListener("lostpointercapture", event => finish(event, false));
}
