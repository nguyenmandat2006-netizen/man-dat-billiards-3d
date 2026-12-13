import { search, type Search } from './ai.ts';

self.onmessage = (event: MessageEvent<Search & { token: number }>) => {
  const { token, ...input } = event.data;
  self.postMessage({ token, plan: search(input) });
};
