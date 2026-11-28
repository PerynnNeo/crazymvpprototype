import { redirect } from "next/navigation";

export default function HarborlineInvoicesPage() {
  redirect("/app/workspace?live=1&demo=harborline");
}
