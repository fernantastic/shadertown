export function guardExportNavigation(): () => void {
  const confirmLeave = (event: BeforeUnloadEvent) => {
    event.preventDefault();
    event.returnValue = "";
  };
  window.addEventListener("beforeunload", confirmLeave);
  return () => window.removeEventListener("beforeunload", confirmLeave);
}
