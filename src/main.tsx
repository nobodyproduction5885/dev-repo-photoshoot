import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { PointStudio } from "./components/PointStudio";
import "./styles.css";
import "./point-studio.css";
import "./onboarding.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
    <PointStudio />
  </StrictMode>
);
