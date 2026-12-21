import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { useEditor } from "./store/editor";
import { useSim } from "./store/sim";
import "./styles.css";

if (import.meta.env.DEV) (window as any).__arubaplan = { useEditor, useSim };

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
