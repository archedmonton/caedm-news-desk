"use client";

import { Camera, Loader2, Minus, Plus, Trash2 } from "lucide-react";
import * as React from "react";
import { Avatar, type AvatarPerson } from "@/components/avatar";
import type { ActionState } from "@/components/forms";
import { Button } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";

const TYPES = ["image/jpeg", "image/png", "image/webp"];
/** Phone photos are large; the browser shrinks them before upload, so only the original is limited here. */
const MAX_ORIGINAL_BYTES = 15 * 1024 * 1024;
const OUTPUT = 512;
const MAX_ZOOM = 3;

type Crop = { x: number; y: number; zoom: number };
type Picked = { src: string; w: number; h: number };

const canvasBlob = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));

/**
 * Upload, reposition, replace or remove the signed-in person's picture. The photo is cropped to a square in the
 * browser (so a 10 MB phone photo becomes a small upload); the server then checks and re-encodes it.
 */
export function AvatarEditor({
  person,
  uploadAction,
  removeAction,
}: {
  person: AvatarPerson;
  uploadAction: (p: ActionState, fd: FormData) => Promise<ActionState>;
  removeAction: (p: ActionState) => Promise<ActionState>;
}) {
  const dialog = React.useRef<HTMLDialogElement>(null);
  const input = React.useRef<HTMLInputElement>(null);
  const img = React.useRef<HTMLImageElement>(null);
  const drag = React.useRef<{ px: number; py: number; x: number; y: number } | null>(null);
  const [picked, setPicked] = React.useState<Picked | null>(null);
  const [crop, setCrop] = React.useState<Crop>({ x: 0, y: 0, zoom: 1 });
  const [view, setView] = React.useState(280);
  const [state, setState] = React.useState<ActionState>(null);
  const [confirmRemove, setConfirmRemove] = React.useState(false);
  const [pending, startTransition] = React.useTransition();

  const base = picked ? view / Math.min(picked.w, picked.h) : 1;
  const clamp = React.useCallback(
    (c: Crop): Crop => {
      if (!picked) return c;
      const zoom = Math.min(MAX_ZOOM, Math.max(1, c.zoom));
      const w = picked.w * base * zoom;
      const h = picked.h * base * zoom;
      return { zoom, x: Math.min(0, Math.max(view - w, c.x)), y: Math.min(0, Math.max(view - h, c.y)) };
    },
    [picked, base, view],
  );

  const choose = (file: File | undefined) => {
    setState(null);
    if (!file) return;
    if (!TYPES.includes(file.type)) return setState({ error: "Please choose a JPEG, PNG or WebP picture." });
    if (file.size > MAX_ORIGINAL_BYTES) return setState({ error: "That picture is over 15 MB. Please choose a smaller one." });
    const reader = new FileReader();
    reader.onload = () => {
      const probe = new Image();
      probe.onload = () => {
        if (probe.naturalWidth < 64 || probe.naturalHeight < 64) return setState({ error: "That picture is too small. Please use one at least 64 pixels wide." });
        const size = Math.min(280, Math.round(window.innerWidth * 0.72));
        setView(size);
        const s = size / Math.min(probe.naturalWidth, probe.naturalHeight);
        setPicked({ src: String(reader.result), w: probe.naturalWidth, h: probe.naturalHeight });
        setCrop({ zoom: 1, x: (size - probe.naturalWidth * s) / 2, y: (size - probe.naturalHeight * s) / 2 });
        dialog.current?.showModal();
      };
      probe.onerror = () => setState({ error: "That picture couldn't be opened. Please choose another JPEG, PNG or WebP picture." });
      probe.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const zoomTo = (zoom: number) =>
    setCrop((c) => {
      const scale = base * c.zoom;
      const next = base * Math.min(MAX_ZOOM, Math.max(1, zoom));
      // Keep the point in the middle of the circle where it is.
      const cx = (view / 2 - c.x) / scale;
      const cy = (view / 2 - c.y) / scale;
      return clamp({ zoom, x: view / 2 - cx * next, y: view / 2 - cy * next });
    });

  const close = () => {
    dialog.current?.close();
    setPicked(null);
    if (input.current) input.current.value = "";
  };

  const save = () => {
    if (!picked || !img.current) return;
    const canvas = document.createElement("canvas");
    canvas.width = OUTPUT;
    canvas.height = OUTPUT;
    const ctx = canvas.getContext("2d")!;
    const scale = base * crop.zoom;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img.current, -crop.x / scale, -crop.y / scale, view / scale, view / scale, 0, 0, OUTPUT, OUTPUT);
    startTransition(async () => {
      // WebP where the browser can encode it; otherwise PNG. The server re-encodes either way.
      const blob = (await canvasBlob(canvas, "image/webp", 0.9)) ?? (await canvasBlob(canvas, "image/png"));
      if (!blob) return setState({ error: "Your browser couldn't prepare the picture. Please try another browser." });
      const fd = new FormData();
      fd.set("avatar", new File([blob], blob.type === "image/webp" ? "avatar.webp" : "avatar.png", { type: blob.type }));
      try {
        const r = await uploadAction(null, fd);
        setState(r);
        if (r?.ok) close();
      } catch {
        setState({ error: "The picture couldn't be saved: the connection dropped. Please try again." });
      }
    });
  };

  const remove = () =>
    startTransition(async () => {
      try {
        setState(await removeAction(null));
      } catch {
        setState({ error: "The picture couldn't be removed: the connection dropped. Please try again." });
      }
      setConfirmRemove(false);
    });

  const onKey = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 40 : 10;
    const moves: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (moves[e.key]) {
      e.preventDefault();
      setCrop((c) => clamp({ ...c, x: c.x + moves[e.key][0], y: c.y + moves[e.key][1] }));
    } else if (e.key === "+" || e.key === "=") zoomTo(crop.zoom + 0.1);
    else if (e.key === "-") zoomTo(crop.zoom - 0.1);
  };

  const hasPicture = !!person.avatarVersion;
  return (
    <div className="flex flex-col items-center gap-3 text-center sm:items-start sm:text-left">
      <div data-testid="avatar-preview">
        <Avatar person={person} size={112} className="ring-4 ring-surface shadow-[0_0_0_1px_var(--color-line)]" />
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        <input
          ref={input}
          id="avatar-file"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="sr-only"
          onChange={(e) => choose(e.target.files?.[0])}
          aria-describedby="avatar-hint"
        />
        <Button type="button" variant="outline" size="sm" onClick={() => input.current?.click()} disabled={pending}>
          <Camera /> {hasPicture ? "Change photo" : "Upload photo"}
        </Button>
        {hasPicture ? (
          confirmRemove ? (
            <span className="inline-flex items-center gap-1">
              <Button type="button" variant="destructive" size="sm" onClick={remove} disabled={pending}>
                {pending ? <Loader2 className="animate-spin" /> : null} Remove photo
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmRemove(false)}>
                Keep it
              </Button>
            </span>
          ) : (
            <Button type="button" variant="ghost" size="sm" className="text-p0 hover:text-p0" onClick={() => setConfirmRemove(true)} disabled={pending}>
              <Trash2 /> Remove
            </Button>
          )
        ) : null}
      </div>
      <p id="avatar-hint" className="max-w-56 text-xs text-muted">
        JPEG, PNG or WebP. You can position it before saving. Only signed-in staff can see it.
      </p>
      {state?.error || state?.message ? (
        <p
          role={state.error ? "alert" : "status"}
          className={cn(
            "rounded-md border px-3 py-2 text-[13px]",
            state.error ? "border-p0/30 bg-p0-soft text-p0" : "border-emerald-200 bg-emerald-50 text-emerald-800",
          )}
        >
          {state.error ?? state.message}
        </p>
      ) : null}

      <dialog
        ref={dialog}
        aria-labelledby="avatar-dialog-title"
        onCancel={(e) => {
          e.preventDefault();
          if (!pending) close();
        }}
        className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-2xl border border-line bg-surface p-0 text-ink shadow-2xl backdrop:bg-ink/40"
      >
        {picked ? (
          <div className="space-y-4 p-5">
            <div>
              <h2 id="avatar-dialog-title" className="font-serif text-lg font-semibold">
                Position your photo
              </h2>
              <p className="text-[13px] text-muted">Drag the photo, or use the arrow keys, to choose what shows in the circle.</p>
            </div>
            <div className="flex items-end justify-center gap-4">
              <div
                role="group"
                tabIndex={0}
                aria-label="Photo position. Use the arrow keys to move it, and plus or minus to zoom."
                onKeyDown={onKey}
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  drag.current = { px: e.clientX, py: e.clientY, x: crop.x, y: crop.y };
                }}
                onPointerMove={(e) => {
                  const d = drag.current;
                  if (d) setCrop((c) => clamp({ ...c, x: d.x + e.clientX - d.px, y: d.y + e.clientY - d.py }));
                }}
                onPointerUp={() => (drag.current = null)}
                onPointerCancel={() => (drag.current = null)}
                onWheel={(e) => zoomTo(crop.zoom - Math.sign(e.deltaY) * 0.1)}
                data-testid="avatar-crop"
                style={{ width: view, height: view }}
                className="relative shrink-0 cursor-grab touch-none overflow-hidden rounded-lg bg-paper active:cursor-grabbing"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  ref={img}
                  src={picked.src}
                  alt=""
                  draggable={false}
                  className="pointer-events-none absolute left-0 top-0 max-w-none select-none"
                  style={{ width: picked.w * base * crop.zoom, height: picked.h * base * crop.zoom, transform: `translate(${crop.x}px, ${crop.y}px)` }}
                />
                <div aria-hidden className="pointer-events-none absolute inset-0 rounded-full shadow-[0_0_0_999px_rgba(31,26,28,0.45)] ring-2 ring-white/90" />
              </div>
            </div>
            <div className="flex items-center gap-3">
              <button type="button" onClick={() => zoomTo(crop.zoom - 0.2)} className="rounded p-1 text-muted hover:bg-paper hover:text-ink" aria-label="Zoom out">
                <Minus className="size-4" />
              </button>
              <input
                type="range"
                min={1}
                max={MAX_ZOOM}
                step={0.01}
                value={crop.zoom}
                onChange={(e) => zoomTo(Number(e.target.value))}
                aria-label="Zoom"
                className="h-1.5 flex-1 accent-maroon-700"
              />
              <button type="button" onClick={() => zoomTo(crop.zoom + 0.2)} className="rounded p-1 text-muted hover:bg-paper hover:text-ink" aria-label="Zoom in">
                <Plus className="size-4" />
              </button>
            </div>
            {state?.error ? (
              <p role="alert" className="rounded-md border border-p0/30 bg-p0-soft px-3 py-2 text-[13px] text-p0">
                {state.error}
              </p>
            ) : null}
            <div className="flex justify-end gap-2 border-t border-line pt-4">
              <Button type="button" variant="ghost" onClick={close} disabled={pending}>
                Cancel
              </Button>
              <Button type="button" onClick={save} disabled={pending} aria-busy={pending}>
                {pending ? <Loader2 className="animate-spin" /> : null}
                {pending ? "Saving…" : "Save photo"}
              </Button>
            </div>
          </div>
        ) : null}
      </dialog>
    </div>
  );
}
