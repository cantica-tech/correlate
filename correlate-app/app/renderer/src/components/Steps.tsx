/** A dialog's steps, the one it is at in bold (REQ-000147-sJpO9KMY, REQ-000148-sJpO9KMY). */
export function Steps({ id, names, at }: { id: string; names: readonly string[]; at: number }) {
  return (
    <ol id={id} className="dlg-steps" aria-label="Steps">
      {names.map((name, i) => (
        <li key={name} aria-current={i === at ? "step" : undefined}>
          {i === at ? <strong>{name}</strong> : name}
        </li>
      ))}
    </ol>
  );
}
