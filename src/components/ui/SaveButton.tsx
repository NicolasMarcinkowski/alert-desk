export type Feedback = {
  kind: "pending" | "ok" | "error";
  text: string;
};

function Indicator({ kind }: { kind: Feedback["kind"] }) {
  if (kind === "pending") {
    return (
      <span
        aria-hidden="true"
        className="size-4 shrink-0 rounded-full border-2 border-current border-r-transparent motion-safe:animate-spin"
      />
    );
  }
  return <span aria-hidden="true">{kind === "ok" ? "✓" : "⚠"}</span>;
}

/** Retour pour les cases à enregistrement immédiat et les erreurs de formulaire. */
export function ActionStatus({ feedback }: { feedback?: Feedback | null }) {
  const error = feedback?.kind === "error";
  return (
    <div role={error ? "alert" : "status"} aria-atomic="true">
      {feedback && (
        <p className={`mt-2 flex items-center gap-2 text-sm font-medium ${error ? "text-warn" : "text-accent"}`}>
          <Indicator kind={feedback.kind} />
          {feedback.text}
        </p>
      )}
    </div>
  );
}

export function SaveButton({
  feedback,
  disabled,
}: {
  feedback?: Feedback | null;
  disabled?: boolean;
}) {
  const pending = feedback?.kind === "pending";
  const label = feedback?.kind === "error" ? null : feedback;
  return (
    <button
      type="submit"
      aria-busy={pending}
      disabled={pending || disabled}
      className={`min-h-10 min-w-44 rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-bg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
        pending
          ? "cursor-wait"
          : feedback?.kind === "ok"
            ? "cursor-pointer disabled:cursor-default"
            : "cursor-pointer hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
      }`}
    >
      <span aria-live="polite" aria-atomic="true" className="flex items-center justify-center gap-2">
        {label && <Indicator kind={label.kind} />}
        {label?.text ?? "Enregistrer"}
      </span>
    </button>
  );
}
