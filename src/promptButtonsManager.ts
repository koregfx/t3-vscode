import * as vscode from 'vscode';
import {
  DEFAULT_PROMPT_BUTTONS,
  PROMPT_BUTTON_ICONS,
  sanitizePromptButtons,
} from './promptButtonsPure';
import type { PromptButtonMode, T3PromptButton } from './types';

function modeLabel(mode: PromptButtonMode | undefined): string {
  switch (mode) {
    case 'current_thread':
      return 'Chat actual';
    case 'composer':
      return 'Compositor';
    default:
      return 'Nuevo hilo';
  }
}

function codiconForButtonIcon(icon?: string): string {
  switch (icon) {
    case 'list':
      return 'list-unordered';
    case 'file':
      return 'file-code';
    case 'check':
      return 'checklist';
    case 'zap':
      return 'zap';
    case 'diff':
      return 'diff';
    case 'terminal':
      return 'terminal';
    case 'branch':
      return 'git-branch';
    case 'star':
      return 'star-full';
    case 'send':
      return 'send';
    default:
      return 'sparkle';
  }
}

export function getConfiguredPromptButtons(): T3PromptButton[] {
  const cfg = vscode.workspace.getConfiguration('t3Code');
  const inspected = cfg.inspect<unknown>('promptButtons');
  const effective =
    inspected?.workspaceFolderValue ??
    inspected?.workspaceValue ??
    inspected?.globalValue;

  if (effective === undefined) {
    return DEFAULT_PROMPT_BUTTONS.map((b) => ({ ...b }));
  }
  return sanitizePromptButtons(effective);
}

export async function savePromptButtons(
  buttons: T3PromptButton[]
): Promise<void> {
  const cfg = vscode.workspace.getConfiguration('t3Code');
  const inspected = cfg.inspect<unknown>('promptButtons');
  const target =
    inspected?.workspaceValue !== undefined
      ? vscode.ConfigurationTarget.Workspace
      : vscode.ConfigurationTarget.Global;
  await cfg.update('promptButtons', buttons, target);
}

export async function runPromptButtonWizard(
  existing?: T3PromptButton
): Promise<T3PromptButton | undefined> {
  const labelInput = await vscode.window.showInputBox({
    title: existing ? `Editar botón: ${existing.label}` : 'Nuevo botón de prompt',
    prompt: 'Nombre corto del botón (se mostrará encima del chat)',
    value: existing?.label ?? '',
    placeHolder: 'Ej: Resumen daily',
  });
  if (labelInput === undefined || !labelInput.trim()) {
    return undefined;
  }
  const label = labelInput.trim();

  const promptInput = await vscode.window.showInputBox({
    title: `Prompt para "${label}"`,
    prompt:
      'Prompt predefinido (admite {{input}}, {{file}}, {{branch}}, {{workspace}})',
    value: existing?.prompt ?? '',
    placeHolder:
      'Ej: Resume los cambios de {{workspace}} (rama {{branch}}) para presentar en la reunión.',
  });
  if (promptInput === undefined || !promptInput.trim()) {
    return undefined;
  }
  const prompt = promptInput.trim();

  const modeChoices: Array<vscode.QuickPickItem & { mode: PromptButtonMode }> = [
    {
      mode: 'new_thread',
      label: '$(add) Nuevo hilo automático',
      description: 'Crea un chat nuevo en este proyecto y lanza el prompt',
      picked: (existing?.mode ?? 'new_thread') === 'new_thread',
    },
    {
      mode: 'current_thread',
      label: '$(comment-discussion) Enviar al chat actual',
      description: 'Envía al hilo abierto (o crea uno nuevo si no hay ninguno)',
      picked: existing?.mode === 'current_thread',
    },
    {
      mode: 'composer',
      label: '$(edit) Rellenar compositor antes de enviar',
      description: 'Coloca el prompt en la caja de texto para editarlo primero',
      picked: existing?.mode === 'composer',
    },
  ];
  const pickedMode = await vscode.window.showQuickPick(modeChoices, {
    title: `Destino al pulsar "${label}"`,
    placeHolder: '¿Cómo debe lanzarse este prompt?',
  });
  if (!pickedMode) {
    return undefined;
  }

  const flagChoices: Array<
    vscode.QuickPickItem & { key: 'includeSelection' | 'askInput' }
  > = [
    {
      key: 'includeSelection',
      label: '$(file-code) Adjuntar selección o archivo actual',
      description: 'Incluye el fragmento/archivo activo del editor como contexto',
      picked: Boolean(existing?.includeSelection),
    },
    {
      key: 'askInput',
      label: '$(comment) Pedir texto rápido ({{input}}) al pulsar',
      description: 'Abre un cuadro rápido para escribir un detalle en la reunión',
      picked: Boolean(existing?.askInput),
    },
  ];
  const pickedFlags = await vscode.window.showQuickPick(flagChoices, {
    title: `Opciones adicionales para "${label}"`,
    placeHolder: 'Marca las opciones que quieras (Enter para continuar)…',
    canPickMany: true,
  });
  if (pickedFlags === undefined) {
    return undefined;
  }

  const includeSelection = pickedFlags.some(
    (f) => f.key === 'includeSelection'
  );
  const askInput = pickedFlags.some((f) => f.key === 'askInput');

  let inputPrompt = existing?.inputPrompt;
  if (askInput) {
    const customQuestion = await vscode.window.showInputBox({
      title: `Pregunta rápida para "${label}"`,
      prompt: 'Texto de ayuda que verás al pulsar el botón',
      value: existing?.inputPrompt ?? '¿Qué tema o petición surgió en la reunión?',
    });
    if (customQuestion === undefined) {
      return undefined;
    }
    inputPrompt = customQuestion.trim() || undefined;
  } else {
    inputPrompt = undefined;
  }

  const iconItems: Array<vscode.QuickPickItem & { iconId: string }> =
    PROMPT_BUTTON_ICONS.map((iconId) => ({
      iconId,
      label: `$(${codiconForButtonIcon(iconId)}) ${iconId}`,
      description: existing?.icon === iconId ? 'Actual' : undefined,
    }));
  const pickedIcon = await vscode.window.showQuickPick(iconItems, {
    title: `Icono para "${label}"`,
    placeHolder: 'Elige un icono para el botón…',
  });
  if (!pickedIcon) {
    return undefined;
  }

  const generatedId =
    existing?.id ||
    `${label
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'prompt'}-${Math.random()
      .toString(36)
      .slice(2, 6)}`;

  const btn: T3PromptButton = {
    id: generatedId,
    label,
    prompt,
    icon: pickedIcon.iconId,
    mode: pickedMode.mode,
    ...(includeSelection ? { includeSelection: true } : {}),
    ...(askInput ? { askInput: true } : {}),
    ...(inputPrompt ? { inputPrompt } : {}),
    ...(existing?.title ? { title: existing.title } : {}),
  };

  return btn;
}

export async function showRunPromptButtonPicker(
  buttons: T3PromptButton[]
): Promise<{ button?: T3PromptButton; openManager?: boolean } | undefined> {
  type Item = vscode.QuickPickItem & {
    button?: T3PromptButton;
    openManager?: boolean;
  };
  const items: Item[] = [
    ...buttons.map((b) => ({
      button: b,
      label: `$(${codiconForButtonIcon(b.icon)}) ${b.label}`,
      description: [
        modeLabel(b.mode),
        b.includeSelection ? '+archivo' : '',
        b.askInput ? '+input' : '',
      ]
        .filter(Boolean)
        .join(' · '),
      detail: b.prompt.replace(/[\r\n]+/g, ' ').slice(0, 110),
    })),
    {
      label: '',
      kind: vscode.QuickPickItemKind.Separator,
    },
    {
      openManager: true,
      label: '$(settings-gear) Configurar botones de prompts…',
      description: 'Crear, editar o restaurar botones',
    },
  ];

  const picked = await vscode.window.showQuickPick(items, {
    title: 'Botones de prompts T3',
    placeHolder: 'Elige un prompt preconfigurado para lanzarlo…',
    matchOnDescription: true,
    matchOnDetail: true,
  });
  if (!picked) {
    return undefined;
  }
  return { button: picked.button, openManager: picked.openManager };
}

export function showManagePromptButtonsPicker(
  onRunButton?: (button: T3PromptButton) => Promise<void>
): Promise<void> {
  return new Promise((resolve) => {
    type ManageItem = vscode.QuickPickItem & {
      action?: 'create' | 'settings' | 'restore';
      button?: T3PromptButton;
    };

    const qp = vscode.window.createQuickPick<ManageItem>();
    const subs: vscode.Disposable[] = [];
    let closed = false;
    let reopening = false;

    qp.title = 'Configurar botones de prompts (reuniones)';
    qp.placeholder = 'Crea, edita, lanza o elimina tus botones preconfigurados…';
    qp.matchOnDescription = true;
    qp.matchOnDetail = true;

    const rebuild = () => {
      const current = getConfiguredPromptButtons();
      qp.items = [
        {
          action: 'create',
          label: '$(add) Crear nuevo botón de prompt',
          description: 'Asistente paso a paso',
        },
        {
          action: 'settings',
          label: '$(json) Editar en settings.json',
          description: 'Abrir t3Code.promptButtons en Ajustes',
        },
        {
          action: 'restore',
          label: '$(discard) Restaurar botones por defecto',
          description: 'Restablecer los 4 botones de reunión',
        },
        {
          label: `Botones configurados (${current.length})`,
          kind: vscode.QuickPickItemKind.Separator,
        },
        ...current.map((btn) => ({
          button: btn,
          label: `$(${codiconForButtonIcon(btn.icon)}) ${btn.label}`,
          description: [
            modeLabel(btn.mode),
            btn.includeSelection ? '+selección' : '',
            btn.askInput ? '+input' : '',
          ]
            .filter(Boolean)
            .join(' · '),
          detail: btn.prompt.replace(/[\r\n]+/g, ' ').slice(0, 120),
          buttons: [
            { iconPath: new vscode.ThemeIcon('play'), tooltip: 'Lanzar ahora' },
            { iconPath: new vscode.ThemeIcon('edit'), tooltip: 'Editar botón' },
            { iconPath: new vscode.ThemeIcon('trash'), tooltip: 'Eliminar botón' },
          ],
        })),
      ];
    };

    const finish = () => {
      for (const s of subs) {
        s.dispose();
      }
      qp.dispose();
      resolve();
    };

    subs.push(
      qp.onDidAccept(async () => {
        const sel = qp.selectedItems[0];
        if (!sel) {
          return;
        }
        if (sel.action === 'create') {
          reopening = true;
          qp.hide();
          const created = await runPromptButtonWizard();
          if (created) {
            const next = [...getConfiguredPromptButtons(), created];
            await savePromptButtons(next);
          }
          await showManagePromptButtonsPicker(onRunButton);
          resolve();
          return;
        }
        if (sel.action === 'settings') {
          qp.hide();
          await vscode.commands.executeCommand(
            'workbench.action.openSettings',
            't3Code.promptButtons'
          );
          return;
        }
        if (sel.action === 'restore') {
          await savePromptButtons(DEFAULT_PROMPT_BUTTONS);
          rebuild();
          void vscode.window.setStatusBarMessage(
            'T3 Code: botones de reunión restaurados',
            2200
          );
          return;
        }
        if (sel.button) {
          reopening = true;
          qp.hide();
          const updated = await runPromptButtonWizard(sel.button);
          if (updated) {
            const list = getConfiguredPromptButtons().map((b) =>
              b.id === sel.button!.id ? updated : b
            );
            await savePromptButtons(list);
          }
          await showManagePromptButtonsPicker(onRunButton);
          resolve();
        }
      }),
      qp.onDidTriggerItemButton(async (ev) => {
        const btn = ev.item.button;
        if (!btn || closed) {
          return;
        }
        const idx = ev.item.buttons?.indexOf(ev.button) ?? -1;
        if (idx === 0) {
          qp.hide();
          if (onRunButton) {
            await onRunButton(btn);
          }
          return;
        }
        if (idx === 1) {
          reopening = true;
          qp.hide();
          const updated = await runPromptButtonWizard(btn);
          if (updated) {
            const list = getConfiguredPromptButtons().map((b) =>
              b.id === btn.id ? updated : b
            );
            await savePromptButtons(list);
          }
          await showManagePromptButtonsPicker(onRunButton);
          resolve();
          return;
        }
        if (idx === 2) {
          const remaining = getConfiguredPromptButtons().filter(
            (b) => b.id !== btn.id
          );
          await savePromptButtons(remaining);
          rebuild();
        }
      }),
      qp.onDidHide(() => {
        closed = true;
        if (!reopening) {
          finish();
        } else {
          for (const s of subs) {
            s.dispose();
          }
          qp.dispose();
        }
      })
    );

    rebuild();
    qp.show();
  });
}
