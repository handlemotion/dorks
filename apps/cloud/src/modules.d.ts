// A Data module (wrangler.jsonc `rules`): the file's bytes.
declare module "*.bin" {
  const data: ArrayBuffer;
  export default data;
}
