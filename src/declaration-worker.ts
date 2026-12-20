import { parseDeclarations } from "./parseDeclarations";
self.onmessage = (e: MessageEvent<string>) =>
  self.postMessage(parseDeclarations(e.data));
