# reviews/

What each thing in here is, so a dated audit is never mistaken for current
state.

- **[STATUS.md](./STATUS.md)** — the only document that describes the project as
  it is *now*: ready, partial, or not started, with the test or benchmark that
  backs each claim. Start here.
- **plans/** — intended future work. A plan states its own status in its header;
  a work package marked DONE names the evidence.
- **handoffs/** — what one working session did and left open. Written to be read
  by whoever picks the work up next, and not revised afterwards.
- **correctness/**, **security/**, **research/** — point-in-time audits and
  investigations, each pinned to the commit it examined. They are records of
  what was true on their date; where their findings were later resolved, the
  header says where.

The root of the repository holds the live documents: `README.md` for using the
project, `ARCHITECTURE.md` for how and why it works, `AGENTS.md` for the rules
an agent follows when integrating it.
