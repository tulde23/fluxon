// Ambient, so no import may appear here: a file with one becomes a module, and a
// wildcard declaration inside a module is an augmentation that matches nothing.
declare module '*.svg' {
  const url: string;
  export default url;
}

// Vite's worker imports (`?worker&inline`): a constructor for the bundled worker.
declare module '*?worker&inline' {
  const WorkerConstructor: new () => Worker;
  export default WorkerConstructor;
}
