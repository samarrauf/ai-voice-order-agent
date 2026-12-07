import { redirect } from "next/navigation";

// The default host's front door is the staff dashboard (signed-out visitors land on the login
// page, see proxy.ts). The Olive hosts never reach this file: lib/hosts.ts routes their "/".
export default function Home() {
  redirect("/dashboard");
}
