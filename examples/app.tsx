// Ordinary React. Nothing here knows it will not run on React.

import * as React from "react";

function useFilteredTodos(todos, query) {
  const visible = todos.filter((todo) => todo.title.toLowerCase().includes(query.toLowerCase()));
  const remaining = todos.filter((todo) => !todo.done).length;
  return { visible, remaining };
}

function Row({ todo, onToggle }) {
  renderCount("row");
  return (
    <li class={todo.done ? "done" : ""}>
      <label>
        <input type="checkbox" checked={todo.done} onChange={() => onToggle(todo.id)} />
        {todo.title}
      </label>
    </li>
  );
}

// Not lowerable: `useReducer` has no reactive lowering, so this component keeps
// React's execution model and is mounted as an island. It re-renders on every
// prop change, which is exactly what React components do — and the counter below
// shows the contrast with its fine-grained neighbours.
function LegacyBanner({ remaining }) {
  renderCount("legacy (React)");
  const [dismissals, dismiss] = React.useReducer((n) => n + 1, 0);
  return (
    <aside class="legacy">
      React island — {remaining} left, dismissed {dismissals}x
      <button onClick={dismiss}>dismiss</button>
    </aside>
  );
}

function Stats({ remaining, total }) {
  renderCount("stats");
  const label = remaining === 1 ? "item left" : "items left";
  return (
    <p class="stats">
      <strong>{remaining}</strong> {label} of {total}
    </p>
  );
}

function App() {
  renderCount("app");
  const [todos, setTodos] = useState([
    { id: 1, title: "Recover the reactive graph", done: true },
    { id: 2, title: "Fuse cheap derivations", done: false },
    { id: 3, title: "Key the collection", done: false },
    { id: 4, title: "Preserve snapshot semantics", done: false },
  ]);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState("");

  const { visible, remaining } = useFilteredTodos(todos, query);

  const toggle = (id) => setTodos(todos.map((todo) => (todo.id === id ? { ...todo, done: !todo.done } : todo)));

  const add = () => {
    if (!draft) return;
    setTodos([...todos, { id: Date.now(), title: draft, done: false }]);
    setDraft("");
  };

  useEffect(() => {
    document.title = `${remaining} left`;
  });

  return (
    <main>
      <h1>Todos</h1>

      <div class="controls">
        <input
          class="filter"
          placeholder="filter"
          value={query}
          onInput={(event) => setQuery(event.target.value)}
        />
        <input
          class="draft"
          placeholder="new todo"
          value={draft}
          onInput={(event) => setDraft(event.target.value)}
        />
        <button onClick={add}>add</button>
      </div>

      <Stats remaining={remaining} total={todos.length} />
      <LegacyBanner remaining={remaining} />

      {visible.length > 0 ? (
        <ul>
          {visible.map((todo) => (
            <Row key={todo.id} todo={todo} onToggle={toggle} />
          ))}
        </ul>
      ) : (
        <p class="empty">nothing matches "{query}"</p>
      )}
    </main>
  );
}

export { App };
