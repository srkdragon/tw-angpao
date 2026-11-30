// The bridge script is bundled as text (`import ... with { type: "text" }`).
declare module "*.py" {
  const source: string;
  export default source;
}
