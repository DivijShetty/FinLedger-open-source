import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, Loader2, Plus } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/lib/supabase";
import { errorMessage } from "@/lib/ledger";
import { cn } from "@/lib/utils";

export type CategoryOption = { id: string; name: string; archived_at: string | null };

export function CategoryPicker({
  userId,
  kind,
  options,
  recent,
  value,
  onChange,
  disabled,
}: {
  userId: string;
  kind: "income" | "expense";
  options: CategoryOption[];
  recent: string[];
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [creating, setCreating] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const selected = options.find((c) => c.id === value) ?? null;
  const rank = useMemo(() => new Map(recent.map((id, i) => [id, i])), [recent]);
  const trimmed = query.trim();
  const filtered = useMemo(() => {
    const q = trimmed.toLowerCase();
    const list = q ? options.filter((c) => c.name.toLowerCase().includes(q)) : options;
    return list;
  }, [options, trimmed]);
  const exactMatch = options.some((c) => c.name.toLowerCase() === trimmed.toLowerCase());
  const canCreate = trimmed.length > 0 && !exactMatch;
  const rows = filtered.length;
  const total = rows + (canCreate ? 1 : 0);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setActive(() => {
      const i = filtered.findIndex((c) => c.id === value);
      return Math.max(0, i);
    });
  }, [open, filtered, value]);

  useEffect(() => {
    if (!open) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-idx="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  function choose(id: string) {
    onChange(id);
    setOpen(false);
    setQuery("");
  }

  async function createCategory() {
    if (creating) return;
    setCreating(true);
    const { data, error } = await supabase
      .from("categories")
      .insert({ user_id: userId, name: trimmed.slice(0, 60), kind })
      .select("id")
      .single();
    setCreating(false);
    if (error) {
      toast.error(errorMessage(error));
      return;
    }
    await qc.invalidateQueries({ queryKey: ["categories", userId] });
    if (data?.id) choose(data.id);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (total === 0) return;
      setActive((i) => {
        const next = e.key === "ArrowDown" ? i + 1 : i - 1;
        return (next + total) % total;
      });
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (canCreate && active === 0) {
        void createCategory();
        return;
      }
      const pick = filtered[canCreate ? active - 1 : active];
      if (pick) choose(pick.id);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
    }
  }

  return (
    <div ref={boxRef} className="relative">
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          setOpen((o) => !o);
          setQuery("");
          setTimeout(() => inputRef.current?.focus(), 0);
        }}
        className={cn(
          "mt-1 flex h-9 w-full items-center justify-between gap-2 rounded-md border border-input bg-transparent px-3 text-sm shadow-xs focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50",
          !selected && "text-muted-foreground",
        )}
      >
        <span className="truncate">{selected ? selected.name : "Choose category"}</span>
        <ChevronDown className="size-4 shrink-0 opacity-60" />
      </button>

      {open && (
        <div className="absolute left-0 right-0 z-50 mt-1 overflow-hidden rounded-md border bg-popover shadow-md">
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
            placeholder="Search categories"
            autoComplete="off"
            spellCheck={false}
            className="h-9 w-full border-b bg-transparent px-3 text-sm outline-none placeholder:text-muted-foreground"
          />
          <div ref={listRef} role="listbox" className="max-h-60 overflow-y-auto p-1">
            {canCreate && (
              <button
                type="button"
                data-idx={0}
                role="option"
                aria-selected={false}
                onMouseEnter={() => setActive(0)}
                onClick={() => void createCategory()}
                className={cn(
                  "flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm",
                  active === 0 && "bg-accent text-accent-foreground",
                )}
              >
                {creating ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Plus className="size-4" />
                )}
                Create “{trimmed.slice(0, 60)}”
              </button>
            )}
            {filtered.map((c, i) => {
              const idx = canCreate ? i + 1 : i;
              const isRecent = rank.has(c.id);
              return (
                <button
                  key={c.id}
                  type="button"
                  data-idx={idx}
                  role="option"
                  aria-selected={c.id === value}
                  onMouseEnter={() => setActive(idx)}
                  onClick={() => choose(c.id)}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm",
                    active === idx && "bg-accent text-accent-foreground",
                  )}
                >
                  <Check
                    className={cn("size-4 shrink-0", c.id === value ? "opacity-100" : "opacity-0")}
                  />
                  <span className="truncate">{c.name}</span>
                  {isRecent && !trimmed && (
                    <span className="ml-auto shrink-0 text-xs text-muted-foreground">Recent</span>
                  )}
                </button>
              );
            })}
            {total === 0 && (
              <p className="px-2 py-2 text-sm text-muted-foreground">No matching category</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
