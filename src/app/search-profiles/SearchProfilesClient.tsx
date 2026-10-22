"use client";

import { useState } from "react";
import { Loader2, Plus, Radar, Save } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { SearchProfile, SearchProfileInput } from "@/lib/types";

const emptyProfile: SearchProfileInput = {
  name: "",
  enabled: true,
  priority: 2,
  queries: [],
  locations: [],
  negativeKeywords: [],
  sourceTypes: ["adzuna", "usajobs"],
  maximumAgeHours: 168,
  minimumScore: 12,
  remoteOnly: false,
};

export function SearchProfilesClient({ initialProfiles }: { initialProfiles: SearchProfile[] }) {
  const [profiles, setProfiles] = useState<SearchProfile[]>(initialProfiles);
  const [creating, setCreating] = useState(false);

  const reload = async () => {
    const response = await fetch("/api/search-profiles");
    const data = (await response.json()) as { profiles: SearchProfile[] };
    setProfiles(data.profiles);
  };

  const seed = async () => {
    await fetch("/api/search-profiles/seed", { method: "POST" });
    await reload();
    toast.success("Default search profiles are ready");
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={seed}><Radar />Seed Recommended Profiles</Button>
        <Button onClick={() => setCreating((value) => !value)}><Plus />New Profile</Button>
      </div>
      {creating ? <ProfileEditor profile={emptyProfile} onSaved={async () => { setCreating(false); await reload(); }} /> : null}
      <div className="grid gap-4 lg:grid-cols-2">
        {profiles.map((profile) => <ProfileEditor key={profile.id} profile={profile} onSaved={reload} />)}
      </div>
    </div>
  );
}

function ProfileEditor({ profile, onSaved }: { profile: SearchProfileInput & { id?: number }; onSaved: () => Promise<void> }) {
  const [form, setForm] = useState(profile);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      const response = await fetch("/api/search-profiles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Unable to save profile");
      toast.success("Search profile saved");
      await onSaved();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to save profile");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle className="text-base">{form.name || "New search profile"}</CardTitle>
        <Button size="sm" aria-pressed={form.enabled} variant={form.enabled ? "secondary" : "outline"} onClick={() => setForm({ ...form, enabled: !form.enabled })}>{form.enabled ? "Enabled" : "Paused"}</Button>
      </CardHeader>
      <CardContent className="grid gap-4">
        <Field label="Name"><Input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></Field>
        <Field label="Queries (one per line)"><Textarea value={form.queries.join("\n")} onChange={(event) => setForm({ ...form, queries: lines(event.target.value) })} /></Field>
        <Field label="Locations (one per line)"><Textarea value={form.locations.join("\n")} onChange={(event) => setForm({ ...form, locations: lines(event.target.value) })} /></Field>
        <Field label="Negative keywords (one per line)"><Textarea value={form.negativeKeywords.join("\n")} onChange={(event) => setForm({ ...form, negativeKeywords: lines(event.target.value) })} /></Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Priority"><Input type="number" min={1} max={5} value={form.priority} onChange={(event) => setForm({ ...form, priority: Number(event.target.value) })} /></Field>
          <Field label="Max age (hours)"><Input type="number" min={1} value={form.maximumAgeHours} onChange={(event) => setForm({ ...form, maximumAgeHours: Number(event.target.value) })} /></Field>
          <Field label="Minimum score"><Input type="number" value={form.minimumScore} onChange={(event) => setForm({ ...form, minimumScore: Number(event.target.value) })} /></Field>
        </div>
        <div className="flex flex-wrap gap-2">
          {(["adzuna", "usajobs"] as const).map((source) => (
            <Button key={source} size="sm" aria-pressed={form.sourceTypes.includes(source)} variant={form.sourceTypes.includes(source) ? "secondary" : "outline"} onClick={() => setForm({ ...form, sourceTypes: form.sourceTypes.includes(source) ? form.sourceTypes.filter((item) => item !== source) : [...form.sourceTypes, source] })}>{source}</Button>
          ))}
          <Button size="sm" aria-pressed={form.remoteOnly} variant={form.remoteOnly ? "secondary" : "outline"} onClick={() => setForm({ ...form, remoteOnly: !form.remoteOnly })}>Remote only</Button>
        </div>
        <Button onClick={save} disabled={saving}>{saving ? <Loader2 className="animate-spin" /> : <Save />}Save Profile</Button>
      </CardContent>
    </Card>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <Label className="grid items-stretch gap-1.5"><span>{label}</span>{children}</Label>;
}

function lines(value: string) {
  return value.split("\n").map((entry) => entry.trim()).filter(Boolean);
}
