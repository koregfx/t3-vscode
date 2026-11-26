import { formatSelectionMessage } from './quickActionsPure';
import type {
  PromptButtonMode,
  SelectionContext,
  T3PromptButton,
} from './types';

export const PROMPT_BUTTON_ICONS = [
  'sparkle',
  'zap',
  'list',
  'file',
  'check',
  'diff',
  'terminal',
  'branch',
  'star',
  'send',
] as const;

export type PromptButtonIcon = (typeof PROMPT_BUTTON_ICONS)[number];

export const DEFAULT_PROMPT_BUTTONS: T3PromptButton[] = [
  {
    id: 'meeting-summary',
    label: 'Resumen reunión',
    icon: 'list',
    mode: 'new_thread',
    title: 'Resumen para reunión',
    prompt:
      'Genera un resumen ejecutivo claro para presentar en reunión sobre el estado actual de {{workspace}} (rama {{branch}}): qué se ha cambiado, decisiones técnicas clave, riesgos o pendientes y próximos pasos.',
  },
  {
    id: 'explain-screen',
    label: 'Explicar pantalla',
    icon: 'file',
    mode: 'current_thread',
    includeSelection: true,
    prompt:
      'Resume en 4 puntos claros y comprensibles qué hace este código de {{file}} y qué impacto funcional tiene, pensado para explicarlo en directo en una reunión.',
  },
  {
    id: 'demo-checklist',
    label: 'Checklist demo',
    icon: 'check',
    mode: 'new_thread',
    title: 'Checklist para demo',
    prompt:
      'Prepara un guion breve para hacer demo en reunión de {{workspace}} (rama {{branch}}): pasos exactos para mostrar lo que funciona, puntos clave a destacar y posibles preguntas técnicas.',
  },
  {
    id: 'meeting-task',
    label: 'Tarea de reunión',
    icon: 'zap',
    mode: 'new_thread',
    askInput: true,
    inputPrompt: '¿Qué petición o tema surgió en la reunión?',
    title: 'Reunión: {{input}}',
    prompt:
      'En contexto de reunión sobre {{workspace}} (rama {{branch}}), analiza y propón un plan concreto (o implementa los cambios si procede) para la siguiente petición:\n\n{{input}}',
  },
];

function slugifyId(label: string): string {
  const slug = label
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'prompt';
}

function normalizeMode(raw: unknown): PromptButtonMode {
  if (raw === 'current_thread' || raw === 'composer' || raw === 'new_thread') {
    return raw;
  }
  return 'new_thread';
}

export function sanitizePromptButtons(raw: unknown): T3PromptButton[] {
  if (!Array.isArray(raw)) {
    return [];
  }

  const out: T3PromptButton[] = [];
  const usedIds = new Set<string>();

  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const obj = item as Record<string, unknown>;
    const label = typeof obj.label === 'string' ? obj.label.trim() : '';
    const prompt = typeof obj.prompt === 'string' ? obj.prompt.trim() : '';
    if (!label || !prompt) {
      continue;
    }

    const baseId =
      typeof obj.id === 'string' && obj.id.trim()
        ? obj.id.trim()
        : slugifyId(label);
    let id = baseId;
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${baseId}-${suffix}`;
      suffix += 1;
    }
    usedIds.add(id);

    const btn: T3PromptButton = {
      id,
      label,
      prompt,
      mode: normalizeMode(obj.mode),
    };

    if (typeof obj.icon === 'string' && obj.icon.trim()) {
      btn.icon = obj.icon.trim();
    }
    if (obj.includeSelection === true) {
      btn.includeSelection = true;
    }
    if (obj.askInput === true) {
      btn.askInput = true;
    }
    if (typeof obj.inputPrompt === 'string' && obj.inputPrompt.trim()) {
      btn.inputPrompt = obj.inputPrompt.trim();
    }
    if (typeof obj.title === 'string' && obj.title.trim()) {
      btn.title = obj.title.trim();
    }

    out.push(btn);
  }

  return out;
}

export function hasInputPlaceholder(template: string): boolean {
  return /\{\{\s*input\s*\}\}/i.test(template);
}

export function interpolatePromptTemplate(
  template: string,
  vars: {
    input?: string;
    file?: string;
    branch?: string;
    workspace?: string;
  }
): string {
  const map: Record<string, string> = {
    input: vars.input?.trim() ?? '',
    file: vars.file?.trim() || 'archivo actual',
    branch: vars.branch?.trim() || 'actual',
    workspace: vars.workspace?.trim() || 'este proyecto',
  };
  return template.replace(
    /\{\{\s*(input|file|branch|workspace)\s*\}\}/gi,
    (_full, key: string) => map[key.toLowerCase()] ?? ''
  );
}

function truncateTitle(text: string, maxChars = 64): string {
  const clean = text.replace(/[\r\n\t]+/g, ' ').trim();
  if (clean.length <= maxChars) {
    return clean;
  }
  return clean.slice(0, Math.max(1, maxChars - 1)) + '…';
}

export function buildPromptButtonPayload(
  button: T3PromptButton,
  opts: {
    input?: string;
    selection?: SelectionContext | null;
    branch?: string | null;
    workspaceName?: string | null;
  }
): { title: string; promptText: string; message: string } {
  const cleanInput = opts.input?.trim() ?? '';
  const vars = {
    input: cleanInput,
    file: opts.selection?.relativePath ?? '',
    branch: opts.branch ?? '',
    workspace: opts.workspaceName ?? '',
  };

  let promptText = interpolatePromptTemplate(button.prompt, vars).trim();
  if (cleanInput && !hasInputPlaceholder(button.prompt)) {
    promptText = promptText ? `${promptText}\n\n${cleanInput}` : cleanInput;
  }

  const message =
    button.includeSelection && opts.selection
      ? formatSelectionMessage(opts.selection, promptText)
      : promptText;

  const rawTitle = button.title
    ? interpolatePromptTemplate(button.title, vars)
    : button.label;
  const title = truncateTitle(rawTitle) || truncateTitle(button.label);

  return { title, promptText, message };
}
