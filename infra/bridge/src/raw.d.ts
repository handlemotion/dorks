// `import text from "./file.md?raw"`: the file as a string (Vite in the tests, the build's raw plugin in the bundle).
declare module "*?raw" {
  const text: string;
  export default text;
}
