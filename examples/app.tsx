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

const ThemeContext = createContext("plain");

// A genuine legacy unit: a class component. Classes are React's execution model
// by nature, so this stays on React and mounts as an island — re-rendering on
// every prop change while its compiled neighbours never re-run.
class LegacyBanner extends React.Component {
  state = { dismissals: 0 };
  render() {
    renderCount("legacy (React)");
    return (
      <aside className="legacy">
        React island — {this.props.remaining} left, dismissed {this.state.dismissals}x
        <button onClick={() => this.setState({ dismissals: this.state.dismissals + 1 })}>dismiss</button>
      </aside>
    );
  }
}

// Context, compiled natively: the value crosses the owner tree as an accessor,
// so a theme change updates exactly the bindings that read it.
function ThemeBadge() {
  const theme = useContext(ThemeContext);
  return <span class="badge">{theme}</span>;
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
  const [theme, cycleTheme] = useReducer((current) => (current === "plain" ? "fancy" : "plain"), "plain");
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
      <ThemeContext.Provider value={theme}>
        <p class="themed">theme: <ThemeBadge /> <button class="cycle" onClick={() => cycleTheme()}>cycle</button></p>
      </ThemeContext.Provider>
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
