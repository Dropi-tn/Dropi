import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { configureApi } from "../shared/api";
import { installErrorReporter } from "../shared/error-reporter";
import { OpsApp } from "./App";
import "../index.css";

installErrorReporter("ops"); // #197: uncaught errors raise an alert
configureApi();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OpsApp />
  </StrictMode>,
);
