import { render, screen } from "@testing-library/react";
import Providers from "../app/Providers";
import { describe, expect, it } from "vitest";
describe("query provider", () => { it("renders children", () => { render(<Providers><span>ready</span></Providers>); expect(screen.getByText("ready")).toBeInTheDocument(); }); });
