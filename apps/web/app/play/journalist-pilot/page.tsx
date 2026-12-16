import { notFound } from "next/navigation";
import { JournalistScene } from "./scene";

export default function JournalistPilotPage() {
  if (process.env.NODE_ENV !== "development") notFound();
  return <JournalistScene />;
}
