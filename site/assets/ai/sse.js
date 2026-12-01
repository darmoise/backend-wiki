// Parsing of the chat/completions SSE stream (stream:true). Pure logic: takes a ReadableStream<Uint8Array>.
import { LlmError, streamErrorChunk, truncatedError } from './llm-errors.js';

export const MAX_BAD_JSON_IN_ROW = 3;

/** Normalizes line breaks; a trailing \r is held back until the next chunk (\r\n may straddle the boundary). */
function normalize(buf) {
  const keep = buf.endsWith('\r') ? '\r' : '';
  const body = keep ? buf.slice(0, -1) : buf;
  return body.replace(/\r\n/g, '\n').replace(/\r/g, '\n') + keep;
}

/** SSE event (a block of lines) -> data or null. */
export function eventData(block) {
  const parts = [];
  for (const line of block.split('\n')) {
    if (!line || line.startsWith(':')) continue;
    if (line.startsWith('data:')) parts.push(line.slice(5).replace(/^ /, ''));
  }
  return parts.length ? parts.join('\n') : null;
}

/**
 * Reads the stream up to [DONE].
 * @param {ReadableStream<Uint8Array>} stream
 * @param {{onText?:(chunk:string)=>void, signal?:AbortSignal, key?:string}} [opts]
 * @returns {Promise<{text:string, usage:object|null, finishReason:string|null, skipped:number, aborted:boolean}>}
 * @throws {LlmError} a chunk with error, invalid JSON more than 3 times in a row, a cut-off without [DONE]; partial holds the received text
 */
export async function readChatStream(stream, { onText = () => {}, signal, key = '' } = {}) {
  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8');
  const result = { text: '', usage: null, finishReason: null, skipped: 0, aborted: false };
  let buf = '';
  let badInRow = 0;
  let done = false;

  const onAbort = () => { reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', onAbort, { once: true });

  function handle(data) {
    if (data.trim() === '[DONE]') { done = true; return; }
    let json;
    try { json = JSON.parse(data); } catch {
      result.skipped += 1;
      badInRow += 1;
      if (badInRow > MAX_BAD_JSON_IN_ROW) throw new LlmError('Не удалось разобрать ответ сервиса (повреждённые данные потока)', { kind: 'bad-stream', partial: result.text });
      return;
    }
    badInRow = 0;
    if (json && json.error) throw streamErrorChunk(json.error, { key, partial: result.text });
    if (json?.usage) result.usage = json.usage;
    const choice = json?.choices?.[0];
    if (choice?.finish_reason) result.finishReason = choice.finish_reason;
    const piece = choice?.delta?.content;
    if (typeof piece === 'string' && piece) {
      result.text += piece;
      onText(piece);
    }
  }

  function drain(final = false) {
    buf = normalize(buf);
    let idx;
    while (!done && (idx = buf.indexOf('\n\n')) !== -1) {
      const block = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const data = eventData(block);
      if (data !== null) handle(data);
    }
    if (final && !done && buf.trim()) {
      const data = eventData(buf.replace(/\r/g, '\n'));
      buf = '';
      if (data !== null) handle(data);
    }
  }

  try {
    while (!done) {
      let chunk;
      try {
        chunk = await reader.read();
      } catch (err) {
        if (signal?.aborted) { result.aborted = true; return result; }
        throw err;
      }
      if (signal?.aborted) { result.aborted = true; return result; }
      if (chunk.done) {
        buf += decoder.decode();
        drain(true);
        break;
      }
      buf += decoder.decode(chunk.value, { stream: true });
      drain();
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    if (!done) reader.cancel().catch(() => {});
  }
  if (!done) throw truncatedError(result.text);
  return result;
}
