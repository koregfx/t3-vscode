import type {
  ComposerAttachment,
  QuickActionDef,
  SelectionContext,
} from './types';

export const DEFAULT_QUICK_ACTIONS: QuickActionDef[] = [
  {
    id: 'explain',
    codicon: 'lightbulb',
    label: 'Explicar código',
    prompt:
      'Explica claramente qué hace este código, paso a paso, y señala cualquier detalle importante.',
  },
  {
    id: 'bugs',
    codicon: 'bug',
    label: 'Buscar bugs y edge cases',
    prompt:
      'Revisa este código en busca de bugs, casos borde, condiciones de carrera o posibles fallos y propón cómo arreglarlos.',
  },
  {
    id: 'refactor',
    codicon: 'wand',
    label: 'Refactorizar y limpiar',
    prompt:
      'Refactoriza este código para hacerlo más limpio, legible y mantenible preservando su comportamiento.',
  },
  {
    id: 'tests',
    codicon: 'beaker',
    label: 'Escribir tests',
    prompt:
      'Escribe tests unitarios completos (incluyendo casos borde) para este código siguiendo las convenciones del proyecto.',
  },
  {
    id: 'optimize',
    codicon: 'zap',
    label: 'Optimizar rendimiento',
    prompt:
      'Analiza el rendimiento y complejidad de este código y propón optimizaciones concretas.',
  },
  {
    id: 'docs',
    codicon: 'book',
    label: 'Documentar y tipar',
    prompt:
      'Añade documentación/docstrings y mejoras de tipado claros y concisos para este código.',
  },
  {
    id: 'diagnostics',
    codicon: 'wrench',
    label: 'Arreglar diagnósticos',
    prompt: 'Corrige los errores y avisos de diagnóstico en este código.',
  },
  {
    id: 'custom',
    codicon: 'comment-discussion',
    label: 'Instrucción personalizada...',
    custom: true,
  },
];

export function computeSafeFence(code: string): string {
  let maxBt = 0;
  const matches = code.matchAll(/`+/g);
  for (const m of matches) {
    if (m[0].length > maxBt) {
      maxBt = m[0].length;
    }
  }
  return '`'.repeat(Math.max(3, maxBt + 1));
}

export function formatSelectionLocation(ctx: Pick<SelectionContext, 'relativePath' | 'filepath' | 'startLine' | 'endLine'>): string {
  const path = ctx.relativePath || ctx.filepath || '[Sin nombre]';
  if (ctx.startLine > 0 && ctx.endLine > 0) {
    return ctx.startLine === ctx.endLine
      ? `${path}:${ctx.startLine}`
      : `${path}:${ctx.startLine}-${ctx.endLine}`;
  }
  return path;
}

export function formatSelectionBlock(ctx: SelectionContext): string {
  const loc = formatSelectionLocation(ctx);
  const fence = computeSafeFence(ctx.text);
  const lang = ctx.languageId || '';
  return [
    `Contexto desde \`${loc}\`:`,
    `${fence}${lang}`,
    ctx.text,
    fence,
  ].join('\n');
}

export function formatSelectionMessage(
  ctx: SelectionContext,
  instruction?: string
): string {
  const out: string[] = [];
  const trimmed = instruction?.trim() ?? '';
  if (trimmed) {
    out.push(trimmed, '');
  }
  out.push(formatSelectionBlock(ctx));
  return out.join('\n');
}

export function buildQuickActionMessage(
  action: QuickActionDef,
  ctx: SelectionContext,
  customInstruction?: string
): string {
  let instruction = (customInstruction ?? action.prompt ?? '').trim();
  if (action.id === 'diagnostics' && ctx.diagnosticsText?.trim()) {
    instruction = `${instruction}\n\nDiagnósticos detectados:\n${ctx.diagnosticsText.trim()}`;
  }
  return formatSelectionMessage(ctx, instruction);
}

export function formatMultipleAttachmentsMessage(
  attachments: ComposerAttachment[],
  instruction: string
): string {
  const out: string[] = [];
  const trimmed = instruction.trim();
  if (trimmed) {
    out.push(trimmed);
  }
  for (const att of attachments) {
    if (out.length > 0) {
      out.push('');
    }
    out.push(formatSelectionBlock(att.context));
  }
  return out.join('\n');
}

export function formatAge(iso?: string | null, nowMs: number = Date.now()): string {
  if (!iso) {
    return '';
  }
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) {
    return '';
  }
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) {
    return `${diffSec}s`;
  }
  if (diffSec < 3600) {
    return `${Math.floor(diffSec / 60)}m`;
  }
  if (diffSec < 86400) {
    return `${Math.floor(diffSec / 3600)}h`;
  }
  return `${Math.floor(diffSec / 86400)}d`;
}

export interface ParsedContextSegment {
  location: string;
  language: string;
  code: string;
}

export interface SplitUserMessage {
  instruction: string;
  attachments: ParsedContextSegment[];
}

export function splitSelectionContextMessage(
  text: string
): SplitUserMessage | null {
  if (!text || !text.includes('Contexto desde `')) {
    return null;
  }
  const lines = text.split(/\r?\n/);
  const instructionLines: string[] = [];
  const attachments: ParsedContextSegment[] = [];

  let i = 0;
  while (i < lines.length) {
    const locMatch = /^Contexto desde `([^`]+)`:\s*$/.exec(lines[i]);
    if (locMatch && i + 1 < lines.length) {
      const fenceMatch = /^(`{3,})(.*)$/.exec(lines[i + 1]);
      if (fenceMatch) {
        const fence = fenceMatch[1];
        const lang = fenceMatch[2].trim();
        const codeLines: string[] = [];
        let j = i + 2;
        let closed = false;
        while (j < lines.length) {
          if (
            lines[j].trimEnd().startsWith(fence) &&
            /^\s*`+\s*$/.test(lines[j]) &&
            lines[j].trim().length >= fence.length
          ) {
            closed = true;
            break;
          }
          codeLines.push(lines[j]);
          j++;
        }
        if (closed) {
          attachments.push({
            location: locMatch[1],
            language: lang,
            code: codeLines.join('\n'),
          });
          i = j + 1;
          continue;
        }
      }
    }
    instructionLines.push(lines[i]);
    i++;
  }

  if (attachments.length === 0) {
    return null;
  }

  return {
    instruction: instructionLines.join('\n').trim(),
    attachments,
  };
}
