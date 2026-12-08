const POINTS = [
  ['See it all in one place', "A grid of every tool's servers, skills and instructions, with the cells that differ marked."],
  ['Copy what’s missing', 'Preview the change, apply it, and the other tool has it, in its own format.'],
  ['Catch drift', 'When a generated file no longer matches the harness, Drift shows the diff and fixes it.'],
  ['Port a whole setup', 'Move a profile to a new machine, or start from one in the marketplace.'],
] as const;

export function ProofPoints() {
  return (
    <section className="home-points">
      {POINTS.map(([title, body], i) => (
        <div key={title}>
          <span>{i + 1}</span>
          <section>
            <h3>{title}</h3>
            <p>{body}</p>
          </section>
        </div>
      ))}
    </section>
  );
}
