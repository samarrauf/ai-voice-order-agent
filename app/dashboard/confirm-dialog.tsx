"use client";

import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui";
import { Modal } from "./pos/dialogs";

// One "are you sure?" popup (and one "type something" popup) for the whole dashboard,
// in place of the browser's own boxes. Answers are the same as before:
// confirm -> true/false, prompt -> the text, or null when cancelled.

type ConfirmOptions = { title: string; message?: string; confirmLabel?: string; danger?: boolean };
type PromptOptions = { title: string; message?: string; confirmLabel?: string; initial?: string };

type Request =
  | ({ kind: "confirm"; done: (ok: boolean) => void } & ConfirmOptions)
  | ({ kind: "prompt"; done: (text: string | null) => void } & PromptOptions);

type Api = {
  confirm: (o: ConfirmOptions) => Promise<boolean>;
  prompt: (o: PromptOptions) => Promise<string | null>;
};

const Context = createContext<Api | null>(null);

export function useDialogs(): Api {
  const api = useContext(Context);
  if (!api) throw new Error("useDialogs needs <DialogProvider>");
  return api;
}

export function DialogProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<Request | null>(null);
  const open = useRef<Request | null>(null);

  const show = useCallback((next: Request) => {
    open.current = next;
    setRequest(next);
  }, []);

  /** Answer the open popup once; `null` = cancelled. */
  const answer = useCallback((value: string | null) => {
    const r = open.current;
    if (!r) return;
    open.current = null;
    setRequest(null);
    if (r.kind === "confirm") r.done(value !== null);
    else r.done(value);
  }, []);
  const cancel = useCallback(() => answer(null), [answer]);

  const [api] = useState<Api>(() => ({
    confirm: (o) => new Promise<boolean>((done) => show({ ...o, kind: "confirm", done })),
    prompt: (o) => new Promise<string | null>((done) => show({ ...o, kind: "prompt", done })),
  }));

  return (
    <Context.Provider value={api}>
      {children}
      {request && (
        <Modal title={request.title} onClose={cancel}>
          <form
            className="space-y-4 overflow-y-auto p-5"
            onSubmit={(e) => {
              e.preventDefault();
              const text = new FormData(e.currentTarget).get("answer");
              answer(typeof text === "string" ? text : "");
            }}
          >
            {request.message && <p className="whitespace-pre-line text-sm leading-relaxed text-ink-muted">{request.message}</p>}
            {request.kind === "prompt" && (
              <input name="answer" defaultValue={request.initial ?? ""} aria-label={request.title} autoFocus autoComplete="off" className="field" />
            )}
            <div className="grid grid-cols-2 gap-2">
              <Button variant="secondary" size="lg" onClick={cancel} autoFocus={request.kind === "confirm"}>
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="lg"
                className={request.kind === "confirm" && request.danger ? "bg-danger! text-canvas!" : undefined}
              >
                {request.confirmLabel ?? "Confirm"}
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </Context.Provider>
  );
}
