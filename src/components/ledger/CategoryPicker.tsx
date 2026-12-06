import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, Loader2, Plus } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/lib/supabase";
import { errorMessage } from "@/lib/ledger";
import { compareOptionNames, cn, isOtherOption } from "@/lib/utils";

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
  const triggerRef = useRef<HTMLButtonElement>(null);

  const selected = options.find((c) => c.id === value) ?? null;
  const trimmed = query.trim();
  const searching = trimmed.length > 0;
  const exactMatch = options.some((c) => c.name.toLowerCase() === trimmed.toLowerCase());
  const canCreate = searching && !exactMatch;

  // Recently used first, then the remaining categories alphabetically. "Other" is
  // never part of the recent group and is always shown last.
  const { recentOptions, restOptions, otherOptions } = useMemo(() => {
    const q = trimmed.toLowerCase();
    const byId = new Map(options.map((c) => [c.id, c]));
    const seen = new Set<string>();
    const recentOptions: CategoryOption[] = [];
    if (!searching) {
      for (const id of recent) {
        const c = byId.get(id);
        if (c && !seen.has(c.id) && !isOtherOption(c.name)) {
          seen.add(c.id);
          recentOptions.push(c);
        }
      }
    }
    const matches = options.filter((c) => !q || c.name.toLowerCase().includes(q));
    const otherOptions = matches.filter((c) => isOtherOption(c.name));
    const restOptions = matches
      .filter((c) => !isOtherOption(c.name) && !seen.has(c.id))
      .sort((a, b) => compareOptionNames(a.name, b.name));
    return { recentOptions, restOptions, otherOptions };
  }, [options, recent, searching, trimmed]);

  const ordered = useMemo(
    () => [...recentOptions, ...restOptions, ...otherOptions],
    [recentOptions, restOptions, otherOptions],
  );
  const total = ordered.length + (canCreate ? 1 : 0);
  const indexById = useMemo(
    () => new Map(ordered.map((c, i) => [c.id, i + (canCreate ? 1 : 0)])),
    [ordered, canCreate],
  );
  const recentCount = recentOptions.length;
  const showGroupHeaders = !searching && recentCount > 0;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const orderedRef = useRef(ordered);
  orderedRef.current = ordered;

  useEffect(() => {
    if (!open) return;
    setActive(
      Math.max(
        0,
        orderedRef.current.findIndex((c) => c.id === value),
      ),
    );
  }, [open, value]);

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
      const pick = ordered[canCreate ? active - 1 : active];
      if (pick) choose(pick.id);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    }
  }

  function renderOption(c: CategoryOption) {
    const idx = indexById.get(c.id) ?? 0;
    return (
      <button
        key={c.id}
        type="button"
        id={`category-option-${idx}`}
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
        <Check className={cn("size-4 shrink-0", c.id === value ? "opacity-100" : "opacity-0")} />
        <span className="truncate">{c.name}</span>
      </button>
    );
  }

  return (
    <div
      ref={boxRef}
      className="relative"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        ref={triggerRef}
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
            role="combobox"
            aria-expanded
            aria-controls="category-listbox"
            aria-autocomplete="list"
            aria-activedescendant={total > 0 ? `category-option-${active}` : undefined}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
            placeholder="Search categories"
            aria-label="Search categories"
            autoComplete="off"
            spellCheck={false}
            className="h-9 w-full border-b bg-transparent px-3 text-sm outline-none placeholder:text-muted-foreground"
          />
          <div
            ref={listRef}
            id="category-listbox"
            role="listbox"
            className="max-h-60 overflow-y-auto p-1"
          >
            {canCreate && (
              <button
                type="button"
                id="category-option-0"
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
            {showGroupHeaders && <GroupLabel>Recently used</GroupLabel>}
            {recentOptions.map(renderOption)}
            {showGroupHeaders && (restOptions.length > 0 || otherOptions.length > 0) && (
              <GroupLabel>All categories</GroupLabel>
            )}
            {restOptions.map(renderOption)}
            {otherOptions.map(renderOption)}
            {total === 0 && (
              <p className="px-2 py-2 text-sm text-muted-foreground">No matching category</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function GroupLabel({ children }: { children: ReactNode }) {
  return (
    <p
      role="presentation"
      className="px-2 pb-0.5 pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"
    >
      {children}
    </p>
  );
}
