declare module "virtual:export-demo-runtime" {
  const runtime: {
    styles: string[];
    files: Record<string, { text: string } | { base64: string }>;
  };
  export default runtime;
}
