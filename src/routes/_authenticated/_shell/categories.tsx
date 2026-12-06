import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Archive, ArchiveRestore, Check, Pencil, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/app/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { supabase } from "@/lib/supabase";
import { errorMessage } from "@/lib/ledger";
import { categoriesQuery } from "@/lib/queries";

export const Route = createFileRoute("/_authenticated/_shell/categories")({
  head: () => ({
    meta: [
      { title: "Categories · FinLedger" },
      { name: "description", content: "Income and expense categories for your ledger." },
      { property: "og:title", content: "Categories · FinLedger" },
      { property: "og:description", content: "Income and expense categories for your ledger." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  loader: ({ context }) => context.queryClient.ensureQueryData(categoriesQuery(context.user.id)),
  component: CategoriesPage,
});

type Cat = { id: string; name: string; kind: "income" | "expense"; archived_at: string | null };

function CategoriesPage() {
  const { user } = Route.useRouteContext();
  const qc = useQueryClient();
  const { data } = useSuspenseQuery(categoriesQuery(user.id));
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"expense" | "income">("expense");
  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["categories"] });
    qc.invalidateQueries({ queryKey: ["transactions"] });
  };

  const add = useMutation({
    mutationFn: async () => {
      const n = name.trim();
      if (!n) throw new Error("Enter a name");
      const { error } = await supabase
        .from("categories")
        .insert({ name: n.slice(0, 60), kind, user_id: user.id });
      if (error) throw error;
    },
    onSuccess: () => {
      setName("");
      invalidate();
      toast.success("Category added");
    },
    onError: (e) => toast.error(e instanceof Error && !("code" in e) ? e.message : errorMessage(e)),
  });

  const patch = useMutation({
    mutationFn: async ({
      id,
      values,
    }: {
      id: string;
      values: { name?: string; archived_at?: string | null };
    }) => {
      const { error } = await supabase.from("categories").update(values).eq("id", id);
      if (error) throw error;
    },
    onSuccess: invalidate,
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <>
      <PageHeader
        title="Categories"
        description="Archived categories stay on past transactions but can't be picked for new ones."
      />
      <form
        className="mb-8 grid grid-cols-[minmax(0,1fr)_auto] gap-2 sm:grid-cols-[minmax(0,1fr)_10rem_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate();
        }}
      >
        <Input
          aria-label="New category name"
          placeholder="New category"
          value={name}
          maxLength={60}
          onChange={(e) => setName(e.target.value)}
        />
        <Select value={kind} onValueChange={(v) => setKind(v as "expense" | "income")}>
          <SelectTrigger aria-label="Category kind" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="expense">Expense</SelectItem>
            <SelectItem value="income">Income</SelectItem>
          </SelectContent>
        </Select>
        <Button type="submit" disabled={add.isPending} className="col-span-2 sm:col-span-1">
          <Plus className="size-4" /> Add
        </Button>
      </form>
      <div className="grid gap-8 md:grid-cols-2">
        {(["expense", "income"] as const).map((k) => (
          <section key={k}>
            <h2 className="mb-3 text-sm font-medium text-muted-foreground">
              {k === "expense" ? "Expense" : "Income"}
            </h2>
            <ul className="divide-y rounded-lg border bg-card">
              {(data as Cat[])
                .filter((c) => c.kind === k)
                .map((c) => (
                  <CategoryRow
                    key={c.id}
                    cat={c}
                    onSave={(values) => patch.mutate({ id: c.id, values })}
                  />
                ))}
            </ul>
          </section>
        ))}
      </div>
    </>
  );
}

function CategoryRow({
  cat,
  onSave,
}: {
  cat: Cat;
  onSave: (v: { name?: string; archived_at?: string | null }) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(cat.name);
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-4 py-2">
      {editing ? (
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) {
              onSave({ name: name.trim() });
              setEditing(false);
            }
          }}
        >
          <Input
            aria-label="Category name"
            value={name}
            maxLength={60}
            autoFocus
            onChange={(e) => setName(e.target.value)}
            className="h-9"
          />
          <div className="flex">
            <Button size="icon" variant="ghost" type="submit" aria-label="Save name">
              <Check className="size-4" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              type="button"
              aria-label="Cancel"
              onClick={() => {
                setName(cat.name);
                setEditing(false);
              }}
            >
              <X className="size-4" />
            </Button>
          </div>
        </form>
      ) : (
        <>
          <p
            className={cat.archived_at ? "truncate text-muted-foreground line-through" : "truncate"}
          >
            {cat.name}
          </p>
          <div className="flex">
            <Button
              size="icon"
              variant="ghost"
              aria-label={`Rename ${cat.name}`}
              onClick={() => setEditing(true)}
            >
              <Pencil className="size-4" />
            </Button>
            {cat.archived_at ? (
              <Button
                size="icon"
                variant="ghost"
                aria-label={`Restore ${cat.name}`}
                onClick={() => onSave({ archived_at: null })}
              >
                <ArchiveRestore className="size-4" />
              </Button>
            ) : (
              <Button
                size="icon"
                variant="ghost"
                aria-label={`Archive ${cat.name}`}
                onClick={() => onSave({ archived_at: new Date().toISOString() })}
              >
                <Archive className="size-4" />
              </Button>
            )}
          </div>
        </>
      )}
    </li>
  );
}
