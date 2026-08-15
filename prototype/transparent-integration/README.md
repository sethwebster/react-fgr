# Transparent React integration prototype

Question: can a consumer select one fine-grained root while leaving its React
modules, imports, hook returns, React root, and React Vite plugin unchanged?

Run the executable probe from the repository root:

```bash
node prototype/transparent-integration/run.mjs
```

The fixture deliberately contains all three integration seams found in the
8-ball trial:

- `App.tsx` is ordinary React and renders the raw imported `<Panel />` name.
- only `Panel.tsx` is selected; its imported `Readout` component and
  `useCounter` hook must join the compiler closure automatically.
- `useCounter` returns `{ ...state, doubled, increment }` without expanding the
  store state into explicit fields.
- `@vitejs/plugin-react` has no matching `exclude` configuration.

The Vite config opts into `experimentalTransparentIntegration`. The flag is a
guardrail for this branch, not a proposed permanent requirement.

The probe builds the app, opens it in a browser under React Strict Mode, and
checks fine-grained state, a callback into the React parent, a React prop update
back into the compiled subtree, stable DOM identity, and single mounting.

This directory is an exploration fixture, not a promised API or compatibility
matrix. The captured verdict and known gaps live in `VERDICT.md`.
