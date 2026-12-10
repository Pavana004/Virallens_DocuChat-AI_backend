import type { PdfPage, TextChunk } from '../types/index.js';

// ~4 characters per token for English prose (no tokenizer dependency needed for an MVP).
const CHARS_PER_TOKEN = 4;

export interface ChunkOptions {
  targetTokens?: number; // spec: 500-800
  overlapTokens?: number; // spec: 75-100
}

/** Splits text into sentence-ish units, hard-splitting anything longer than maxChars. */
function splitUnits(text: string, maxChars: number): string[] {
  const sentences = text
    .split(/(?<=[.!?])\s+|\n{2,}/)
    .map((s) => s.trim())
    .filter(Boolean);

  const units: string[] = [];
  for (const s of sentences) {
    if (s.length <= maxChars) {
      units.push(s);
      continue;
    }
    let current = '';
    for (const word of s.split(/\s+/)) {
      if (current && current.length + word.length + 1 > maxChars) {
        units.push(current);
        current = word;
      } else {
        current = current ? `${current} ${word}` : word;
      }
    }
    if (current) units.push(current);
  }
  return units;
}

/**
 * Chunks a document page by page. Chunks never cross page boundaries, so every
 * chunk has exactly one page number (needed for accurate citations). Consecutive
 * chunks on the same page overlap by roughly `overlapTokens`.
 */
export function chunkDocument(pages: PdfPage[], options: ChunkOptions = {}): TextChunk[] {
  const targetChars = (options.targetTokens ?? 650) * CHARS_PER_TOKEN;
  const overlapChars = (options.overlapTokens ?? 90) * CHARS_PER_TOKEN;

  const chunks: TextChunk[] = [];
  let chunkIndex = 0;

  const emit = (pageNumber: number, parts: string[]) => {
    const content = parts.join(' ').trim();
    // skip empty / meaningless chunks (e.g. a lone page number)
    if (content.replace(/[^\p{L}\p{N}]/gu, '').length < 10) return;
    chunks.push({ pageNumber, chunkIndex: chunkIndex++, content });
  };

  for (const page of pages) {
    if (!page.text.trim()) continue;
    const units = splitUnits(page.text, targetChars);

    let current: string[] = [];
    let currentLen = 0;
    let newUnits = 0; // units added since the last emit (excludes carried-over overlap)

    for (const unit of units) {
      if (current.length > 0 && currentLen + unit.length + 1 > targetChars) {
        emit(page.pageNumber, current);

        // carry the tail of this chunk into the next one as overlap
        const carry: string[] = [];
        let carryLen = 0;
        for (let i = current.length - 1; i >= 0; i--) {
          const s = current[i]!;
          if (carryLen + s.length > overlapChars * 1.5) break;
          carry.unshift(s);
          carryLen += s.length + 1;
          if (carryLen >= overlapChars) break;
        }
        current = carry;
        currentLen = carryLen;
        newUnits = 0;
      }
      current.push(unit);
      currentLen += unit.length + 1;
      newUnits++;
    }

    if (current.length > 0 && newUnits > 0) emit(page.pageNumber, current);
  }

  return chunks;
}
