import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { configureApi } from "../shared/api";
import { OpsApp } from "./App";
import "../index.css";

configureApi();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OpsApp />
  </StrictMode>,
);
