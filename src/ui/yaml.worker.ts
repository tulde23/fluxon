// monaco-yaml's worker, through a file of our own: Vite refuses the package's worker imported
// directly ("Unexpected usage", monaco-yaml's README).
import 'monaco-yaml/yaml.worker.js';
