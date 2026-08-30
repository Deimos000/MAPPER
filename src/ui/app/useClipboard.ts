/**
 * Copy-to-clipboard that tells the truth when it fails.
 *
 * `navigator.clipboard` is gated on a SECURE CONTEXT. A dev server on
 * `http://192.168.x.x`, a LAN demo, an old in-app webview or a user who has
 * denied the clipboard permission all end with the API either absent or
 * rejecting — and a copy button that silently does nothing is worse than no
 * copy button, because the player walks away believing the code is on their
 * clipboard and pastes something else to their friend.
 *
 * So there are three outcomes, not two:
 *   'copied' — it is on the clipboard, say so briefly.
 *   'manual' — it is not, and the UI must show the text for selection instead.
 *   'idle'   — nothing has happened yet.
 *
 * The `execCommand` fallback is deprecated and is still the only thing that
 * works on a non-secure origin, which is exactly the case this exists for.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

export type CopyStatus = 'idle' | 'copied' | 'manual';

/** How long the confirmation stays up before the button goes back to normal. */
const CONFIRM_MS = 2400;

async function writeViaAsyncApi(text: string): Promise<boolean> {
  try {
    const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
    if (clipboard === undefined || typeof clipboard.writeText !== 'function') return false;
    await clipboard.writeText(text);
    return true;
  } catch {
    // Denied, or a non-secure origin that exposes the object but rejects.
    return false;
  }
}

/**
 * The legacy path: a textarea, off-screen but focusable, selected and copied.
 * `position: fixed` with a zero-ish size rather than `display: none`, because a
 * hidden element cannot hold a selection and the copy would be a no-op.
 */
function writeViaExecCommand(text: string): boolean {
  if (typeof document === 'undefined') return false;
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.setAttribute('aria-hidden', 'true');
  area.style.position = 'fixed';
  area.style.top = '0';
  area.style.left = '0';
  area.style.width = '1px';
  area.style.height = '1px';
  area.style.opacity = '0';
  document.body.appendChild(area);
  try {
    area.focus({ preventScroll: true });
    area.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    area.remove();
  }
}

export interface Clipboard {
  status: CopyStatus;
  /** Attempt a copy; resolves once the status has settled. */
  copy: (text: string) => Promise<CopyStatus>;
  /** Put the control back to its resting label, e.g. when the text changes. */
  reset: () => void;
}

export function useClipboard(): Clipboard {
  const [status, setStatus] = useState<CopyStatus>('idle');
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, []);

  const reset = useCallback(() => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    setStatus('idle');
  }, []);

  const copy = useCallback(async (text: string): Promise<CopyStatus> => {
    const ok = (await writeViaAsyncApi(text)) || writeViaExecCommand(text);
    const next: CopyStatus = ok ? 'copied' : 'manual';
    // The await above means this can land after the component has gone.
    if (!aliveRef.current) return next;

    setStatus(next);
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    // The manual state is not a transient confirmation — it is an instruction
    // to select the text yourself, and it stays until the player acts on it.
    if (ok) {
      timerRef.current = setTimeout(() => {
        if (aliveRef.current) setStatus('idle');
      }, CONFIRM_MS);
    }
    return next;
  }, []);

  return { status, copy, reset };
}
