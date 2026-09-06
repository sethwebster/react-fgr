/** Crew's keyed roster shape, shared by the DOM and production browser checks. */
export const localHelperRoster = `
  function Avatar({ bot, active }) {
    useEffect(() => {
      record("mount:" + bot.slug);
      return () => record("cleanup:" + bot.slug);
    }, []);
    return <img src={bot.avatar} alt={bot.name} data-active={active} />;
  }
  function App() {
    const [bots, setBots] = useState([
      { slug: "a", name: "Alpha", avatar: "/a.png", status: "idle" },
      { slug: "b", name: "Beta", avatar: "/b.png", status: "idle" }
    ]);
    const [selected, setSelected] = useState("");
    const [handle, setHandle] = useState(true);
    const contents = (bot, showHandle = true) => {
      const details = { selected: selected === bot.slug, status: bot.status };
      return <>
        {showHandle ? <span className="handle">drag</span> : null}
        <Avatar bot={bot} active={details.selected} />
        <span className="label">{bot.name}:{details.status}</span>
      </>;
    };
    return <div>
      <button id="refresh" onClick={() => setBots(bots.map(bot => ({ ...bot })))}>refresh</button>
      <button id="update" onClick={() => setBots(bots.map(bot => bot.slug === "a" ? { ...bot, name: "Updated", status: "busy" } : bot))}>update</button>
      <button id="reverse" onClick={() => setBots([...bots].reverse())}>reverse</button>
      <button id="handle" onClick={() => setHandle(!handle)}>handle</button>
      <button id="avatar" onClick={() => setBots(bots.map(bot => bot.slug === "a" ? { ...bot, avatar: "/new.png" } : bot))}>avatar</button>
      <button id="remove" onClick={() => setBots(bots.filter(bot => bot.slug !== "a"))}>remove</button>
      {bots.map(bot => <div key={bot.slug} className="row" data-bot={bot.slug}>
        <button className="primary" onClick={() => setSelected(bot.slug)}>{contents(bot, handle)}</button>
        <aside>{contents(bot, false)}</aside>
      </div>)}
      <output>{selected}</output>
    </div>;
  }
`;
