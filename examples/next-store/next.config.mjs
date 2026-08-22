import { withReactFgr } from "@react-fgr/next";

/** @type {import('next').NextConfig} */
const config = {};

// REACT_FGR=0 flips the whole app back to mainline React — same source, stock Next.
export default withReactFgr(config, { census: "react-fgr-census.json" });
