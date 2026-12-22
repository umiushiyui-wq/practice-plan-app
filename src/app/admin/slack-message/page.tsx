import { AdminGate } from "@/components/AdminGate";
import { SlackMessageApp } from "@/components/SlackMessageApp";

export default function SlackMessagePage() {
  return (
    <AdminGate>
      <SlackMessageApp />
    </AdminGate>
  );
}
