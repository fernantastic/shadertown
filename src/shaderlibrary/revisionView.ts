export function revisionActionLabel(action: string, manual = true): string {
  if (action === "create") return "Created";
  if (action === "save") return "Saved";
  if (action === "restore") return "Restored from an earlier version";
  if (action === "fork") return "Created as a fork";
  if (action === "save_as") return "Created with Save As";
  if (action === "collaboration_snapshot") return manual ? "Saved collaboration snapshot" : "Collaboration recovery autosave";
  return "Recovery autosave";
}

export function createRevisionRow(revision: { createdAt: string; action: string; createdByName: string; saved: boolean | number }, open: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "revision-row";
  button.classList.toggle("current-saved", !!revision.saved);
  const label = document.createElement("span");
  label.textContent = new Date(revision.createdAt).toLocaleString();
  const detail = document.createElement("small");
  detail.textContent = `${revisionActionLabel(revision.action)} · ${revision.createdByName}${revision.saved ? " · Current saved" : ""}`;
  button.append(label, detail);
  button.onclick = open;
  return button;
}
