import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseSync } from '@swc/core';

const IGNORED_PREFIXES = [
  'node_modules/',
  'dist/',
  '.wrangler/',
  '.cache/',
  '.ona/',
  'bin/',
  'docs/',
  'vendor/',
];

const IGNORED_FILES = new Set(['worker-configuration.d.ts']);

const SOURCE_FILE_PATTERN = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const TEST_FILE_PATTERN = /[._-](?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/;
const ACCEPTED_PACKAGE_TEST_PATTERN =
  /^packages\/[^/]+\/tests\/.+\.test\.tsx?$/;

const LICENSE_MARKER =
  /\b(?:SPDX-License-Identifier:|Copyright\b|Licensed under\b|Permission is hereby granted\b)|\(c\)|©/i;

const ALLOWED_LINE_DIRECTIVES = [
  /^\/\/\/\s*<reference\b/,
  /^\/\/\s*@(?:ts-check|ts-nocheck|ts-expect-error|ts-ignore|jsx|jsxImportSource|jsxFrag|jsxRuntime|vitest-environment|jest-environment)\b/,
  /^\/\/\s*(?:oxlint|eslint)-(?:disable|enable)(?:-next-line|-line)?\b/,
  /^\/\/\s*(?:prettier|oxfmt|biome)-ignore(?:-start|-end)?\b/,
  /^\/\/\s*(?:v8|c8|istanbul)\s+ignore\b/,
];

const ALLOWED_BLOCK_DIRECTIVES = [
  /^\/\*\*(?!\*|\/)/,
  /^\/\*\s*(?:oxlint|eslint)-(?:disable|enable)(?:-next-line|-line)?\b/,
  /^\/\*\s*(?:prettier|oxfmt|biome)-ignore(?:-start|-end)?\b/,
  /^\/\*\s*(?:[@#]__PURE__|@__NO_SIDE_EFFECTS__|@vite-ignore|webpackChunkName:|v8\s+ignore|c8\s+ignore|istanbul\s+ignore)\b/,
];

export interface Violation {
  file: string;
  line: number;
  column: number;
  rule: 'package-test-placement' | 'no-ordinary-comment' | 'parse-error';
  message: string;
}

interface ExtractedComment {
  kind: 'line' | 'block';
  text: string;
  startByte: number;
  endByte: number;
  line: number;
  column: number;
}

function normalizePath(filePath: string): string {
  return filePath.replaceAll('\\', '/').replace(/^\.\//, '');
}

function isIgnored(filePath: string): boolean {
  const normalized = normalizePath(filePath);
  if (IGNORED_FILES.has(normalized)) return true;
  return IGNORED_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

export function checkPackageTestPlacement(filePath: string): Violation[] {
  const normalized = normalizePath(filePath);
  if (!normalized.startsWith('packages/')) return [];
  if (!TEST_FILE_PATTERN.test(normalized)) return [];
  if (ACCEPTED_PACKAGE_TEST_PATTERN.test(normalized)) return [];

  const packageName = normalized.split('/')[1];
  return [
    {
      file: normalized,
      line: 1,
      column: 1,
      rule: 'package-test-placement',
      message: `Package test must live at packages/${packageName}/tests/<module>.test.ts (or .test.tsx). Move or rename this file.`,
    },
  ];
}

function isAstNode(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function collectMaskedSpans(
  node: unknown,
  spans: Array<[number, number]>,
): void {
  if (Array.isArray(node)) {
    for (const item of node) collectMaskedSpans(item, spans);
    return;
  }
  if (!isAstNode(node)) return;

  const nodeType = node.type;
  const span = node.span;
  if (
    typeof nodeType === 'string' &&
    isAstNode(span) &&
    typeof span.start === 'number' &&
    typeof span.end === 'number' &&
    (nodeType === 'JSXText' ||
      nodeType === 'StringLiteral' ||
      nodeType === 'TemplateElement' ||
      nodeType === 'RegExpLiteral')
  ) {
    spans.push([span.start - 1, span.end - 1]);
  }

  for (const key of Object.keys(node)) {
    if (key === 'span') continue;
    collectMaskedSpans(node[key], spans);
  }
}

function maskSourceBytes(filePath: string, source: string): Buffer {
  const buffer = Buffer.from(source, 'utf8');
  const isTypeScript = /\.(?:[cm]?ts|tsx)$/.test(filePath);
  const isJsx = /\.[jt]sx$/.test(filePath);
  const ast = isTypeScript
    ? parseSync(source, {
        syntax: 'typescript',
        tsx: isJsx,
        decorators: true,
        comments: false,
      })
    : parseSync(source, {
        syntax: 'ecmascript',
        jsx: isJsx,
        decorators: true,
        comments: false,
      });

  const spans: Array<[number, number]> = [];
  collectMaskedSpans(ast, spans);

  const masked = Buffer.from(buffer);
  for (const [start, end] of spans) {
    const safeStart = Math.max(0, start);
    const safeEnd = Math.min(masked.length, end);
    for (let i = safeStart; i < safeEnd; i++) {
      if (masked[i] !== 0x0a) masked[i] = 0x20;
    }
  }
  return masked;
}

function extractComments(original: Buffer, masked: Buffer): ExtractedComment[] {
  const comments: ExtractedComment[] = [];
  let i = 0;
  let line = 1;
  let column = 1;

  if (masked[0] === 0x23 && masked[1] === 0x21) {
    while (i < masked.length && masked[i] !== 0x0a) i++;
    if (masked[i] === 0x0a) {
      i++;
      line = 2;
      column = 1;
    }
  }

  while (i < masked.length) {
    const byte = masked[i];
    const next = masked[i + 1];

    if (byte === 0x2f && next === 0x2f) {
      const startByte = i;
      const startLine = line;
      const startColumn = column;
      while (i < masked.length && masked[i] !== 0x0a) {
        i++;
        column++;
      }
      comments.push({
        kind: 'line',
        text: original.subarray(startByte, i).toString('utf8'),
        startByte,
        endByte: i,
        line: startLine,
        column: startColumn,
      });
      continue;
    }

    if (byte === 0x2f && next === 0x2a) {
      const startByte = i;
      const startLine = line;
      const startColumn = column;
      i += 2;
      column += 2;
      while (
        i < masked.length &&
        !(masked[i] === 0x2a && masked[i + 1] === 0x2f)
      ) {
        if (masked[i] === 0x0a) {
          line++;
          column = 1;
        } else {
          column++;
        }
        i++;
      }
      if (i < masked.length) {
        i += 2;
        column += 2;
      }
      comments.push({
        kind: 'block',
        text: original.subarray(startByte, i).toString('utf8'),
        startByte,
        endByte: i,
        line: startLine,
        column: startColumn,
      });
      continue;
    }

    if (byte === 0x0a) {
      line++;
      column = 1;
    } else {
      column++;
    }
    i++;
  }

  return comments;
}

function leadingLicenseCommentStarts(
  comments: ExtractedComment[],
  original: Buffer,
): Set<number> {
  const allowed = new Set<number>();
  if (comments.length === 0) return allowed;

  let start = 0;
  if (original[0] === 0x23 && original[1] === 0x21) {
    const newline = original.indexOf(0x0a);
    start = newline === -1 ? original.length : newline + 1;
  }

  let cursor = start;
  for (let idx = 0; idx < comments.length; idx++) {
    const current = comments[idx];
    if (!current) break;
    const between = original
      .subarray(cursor, current.startByte)
      .toString('utf8');
    if (between.trim().length > 0) break;

    if (current.kind === 'block') {
      if (LICENSE_MARKER.test(current.text)) {
        allowed.add(current.startByte);
      }
      cursor = current.endByte;
      continue;
    }

    const run: ExtractedComment[] = [current];
    let nextIdx = idx + 1;
    while (nextIdx < comments.length) {
      const prev = run[run.length - 1];
      const next = comments[nextIdx];
      if (!prev || !next || next.kind !== 'line') break;
      if (next.line !== prev.line + 1) break;
      const gap = original
        .subarray(prev.endByte, next.startByte)
        .toString('utf8');
      if (!/^\r?\n[ \t]*$/.test(gap)) break;
      run.push(next);
      nextIdx++;
    }
    const combined = run.map((comment) => comment.text).join('\n');
    if (LICENSE_MARKER.test(combined)) {
      for (const comment of run) allowed.add(comment.startByte);
    }
    cursor = run[run.length - 1]?.endByte ?? cursor;
    idx = nextIdx - 1;
  }

  return allowed;
}

function isAllowedComment(
  comment: ExtractedComment,
  allowedLicenseStarts: Set<number>,
): boolean {
  if (allowedLicenseStarts.has(comment.startByte)) return true;
  const trimmed = comment.text.trim();

  if (comment.kind === 'line') {
    return ALLOWED_LINE_DIRECTIVES.some((pattern) => pattern.test(trimmed));
  }

  return ALLOWED_BLOCK_DIRECTIVES.some((pattern) => pattern.test(trimmed));
}

export function checkComments(filePath: string, source: string): Violation[] {
  const normalized = normalizePath(filePath);
  if (!SOURCE_FILE_PATTERN.test(normalized) || isIgnored(normalized)) return [];

  let masked: Buffer;
  try {
    masked = maskSourceBytes(normalized, source);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return [
      {
        file: normalized,
        line: 1,
        column: 1,
        rule: 'parse-error',
        message: `Could not parse source for comment check: ${detail.split('\n')[0]}`,
      },
    ];
  }

  const original = Buffer.from(source, 'utf8');
  const comments = extractComments(original, masked);
  const allowedLicenseStarts = leadingLicenseCommentStarts(comments, original);

  const violations: Violation[] = [];
  for (const comment of comments) {
    if (isAllowedComment(comment, allowedLicenseStarts)) continue;
    violations.push({
      file: normalized,
      line: comment.line,
      column: comment.column,
      rule: 'no-ordinary-comment',
      message:
        'Remove ordinary comments; keep only license headers, tool directives/pragmas, public API JSDoc, or approved style suppressions. Record architectural rationale in an ADR.',
    });
  }
  return violations;
}

export function violations(filePath: string, source: string): Violation[] {
  const normalized = normalizePath(filePath);
  if (isIgnored(normalized)) return [];
  return [
    ...checkPackageTestPlacement(normalized),
    ...checkComments(normalized, source),
  ];
}

export function listGitFiles(cwd: string): string[] {
  const result = spawnSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { cwd, encoding: 'utf8' },
  );
  if (result.status !== 0) {
    throw new Error(
      `git ls-files failed in ${cwd}: ${(result.stderr || result.stdout).trim()}`,
    );
  }
  return result.stdout
    .split('\0')
    .filter(Boolean)
    .map(normalizePath)
    .filter((file) => {
      if (isIgnored(file)) return false;
      try {
        return lstatSync(join(cwd, file)).isFile();
      } catch {
        return false;
      }
    });
}

export function checkRepository(cwd: string): Violation[] {
  const files = listGitFiles(cwd);
  const allViolations: Violation[] = [];
  for (const file of files) {
    if (!SOURCE_FILE_PATTERN.test(file)) continue;
    const source = readFileSync(join(cwd, file), 'utf8');
    allViolations.push(...violations(file, source));
  }
  return allViolations;
}

function formatViolation(violation: Violation): string {
  return `${violation.file}:${violation.line}:${violation.column} [${violation.rule}] ${violation.message}`;
}

if (import.meta.main) {
  const root = resolve(process.argv[2] ?? process.cwd());
  try {
    const found = checkRepository(root);
    if (found.length > 0) {
      for (const violation of found) {
        process.stderr.write(`${formatViolation(violation)}\n`);
      }
      process.exit(1);
    }
    process.stdout.write('standards check passed\n');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exit(1);
  }
}
