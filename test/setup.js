import { TextDecoder, TextEncoder } from 'node:util';
import fetch from 'node-fetch';

globalThis.fetch ??= fetch;
globalThis.TextEncoder ??= TextEncoder;
globalThis.TextDecoder ??= TextDecoder;
globalThis.authList ??= { noAuthRequired: true };
globalThis.authConfig ??= {};
