import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, createDemoCompany } from "../api";
import { ErrorBox } from "../components";

export function NewCompanyPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [mission, setMission] = useState("");
  const [withTeam, setWithTeam] = useState(true);

  const create = useMutation({
    mutationFn: () => (withTeam ? createDemoCompany(name.trim(), mission.trim()) : api.createCompany({ name: name.trim(), mission: mission.trim() })),
    onSuccess: async (company) => {
      await qc.invalidateQueries({ queryKey: ["companies"] });
      navigate(`/c/${company.id}/${withTeam ? "tasks" : "org"}`);
    },
  });

  return (
    <div className="stack" style={{ maxWidth: 560 }}>
      <div>
        <h1>New company</h1>
        <p className="sub">A company is a team of AI agents with an org chart. Give it a name and a mission.</p>
      </div>
      <form
        className="panel form"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Northwind Studio" autoFocus required />
        </label>
        <label>
          Mission
          <textarea
            value={mission}
            onChange={(e) => setMission(e.target.value)}
            placeholder="What the company exists to do. Every agent sees this."
          />
        </label>
        <label style={{ flexDirection: "row", alignItems: "center", gap: 8, fontWeight: 400, color: "var(--fg)" }}>
          <input type="checkbox" checked={withTeam} onChange={(e) => setWithTeam(e.target.checked)} />
          Start with a CEO, a Creative Director and a CMO
        </label>
        <ErrorBox error={create.error} />
        <div className="form-foot">
          <button type="submit" className="primary" disabled={!name.trim() || create.isPending}>
            {create.isPending ? "Creating…" : "Create company"}
          </button>
        </div>
      </form>
    </div>
  );
}
