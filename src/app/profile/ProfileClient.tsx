"use client";

import { useState, type ReactNode } from "react";
import { Loader2, Save } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { CandidateProfile, DegreeLevel, EnrollmentStatus, RoleType } from "@/lib/candidate-profile";

const ENROLLMENT: Array<[EnrollmentStatus, string]> = [
  ["enrolled", "Enrolled"],
  ["graduated", "Graduated"],
  ["not_enrolled", "Not enrolled"],
  ["unknown", "Not set"],
];
const DEGREES: Array<[DegreeLevel, string]> = [
  ["associate", "Associate"],
  ["bachelors", "Bachelor's"],
  ["masters", "Master's"],
  ["phd", "PhD"],
  ["none", "None"],
  ["unknown", "Not set"],
];
const ROLE_TYPES: Array<[RoleType, string]> = [
  ["internship", "Internship"],
  ["co_op", "Co-op"],
  ["full_time", "Full time"],
  ["contract", "Contract"],
  ["part_time", "Part time"],
];
const WORK_MODES: Array<["remote" | "onsite" | "hybrid", string]> = [
  ["onsite", "On site"],
  ["hybrid", "Hybrid"],
  ["remote", "Remote"],
];

type SaveResult = { profile: { version: string; profile: CandidateProfile }; reevaluated: number };

export function ProfileClient({ initial, version }: { initial: CandidateProfile; version: string }) {
  const [profile, setProfile] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [savedVersion, setSavedVersion] = useState(version);
  const [saving, setSaving] = useState(false);
  const dirty = JSON.stringify(profile) !== JSON.stringify(saved);

  const patch = <K extends keyof CandidateProfile>(section: K, change: Partial<CandidateProfile[K]>) =>
    setProfile((current) => ({ ...current, [section]: { ...current[section], ...change } }));

  const save = async () => {
    setSaving(true);
    try {
      const response = await fetch("/api/candidate-profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profile }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Unable to save the profile");
      const result = data as SaveResult;
      setProfile(result.profile.profile);
      setSaved(result.profile.profile);
      setSavedVersion(result.profile.version);
      toast.success(`Profile saved. Eligibility was rechecked for ${result.reevaluated.toLocaleString()} roles.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to save the profile");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="max-w-3xl space-y-10"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <Section title="Education" note="Internships usually require enrollment and a graduation date inside their window.">
        <Field label="Enrollment">
          <Select
            value={profile.education.enrollmentStatus}
            options={ENROLLMENT}
            onChange={(enrollmentStatus) => patch("education", { enrollmentStatus })}
          />
        </Field>
        <Field label="Degree" hint="The one you are pursuing, or the highest you hold.">
          <Select value={profile.education.degreeLevel} options={DEGREES} onChange={(degreeLevel) => patch("education", { degreeLevel })} />
        </Field>
        <Field label="Graduation">
          <Input
            type="month"
            value={profile.education.graduationDate ?? ""}
            onChange={(event) => patch("education", { graduationDate: event.target.value || null })}
          />
        </Field>
        <Field label="Latest graduation" hint="Set this if you could graduate later, for example to take an internship.">
          <Input
            type="month"
            value={profile.education.latestGraduationDate ?? ""}
            onChange={(event) => patch("education", { latestGraduationDate: event.target.value || null })}
          />
        </Field>
        <Field label="Returning to school after an internship">
          <Tristate value={profile.education.returningToSchool} onChange={(returningToSchool) => patch("education", { returningToSchool })} />
        </Field>
        <Field label="Internship terms" hint="Comma separated, such as Summer 2027, Fall 2027.">
          <ListInput value={profile.internship.availableTerms} onChange={(availableTerms) => patch("internship", { availableTerms })} />
        </Field>
      </Section>

      <Section title="Work authorization">
        <Field label="US citizen">
          <Tristate value={profile.workAuthorization.usCitizen} onChange={(usCitizen) => patch("workAuthorization", { usCitizen })} />
        </Field>
        <Field label="Needs visa sponsorship">
          <Tristate
            value={profile.workAuthorization.requiresSponsorship}
            onChange={(requiresSponsorship) => patch("workAuthorization", { requiresSponsorship })}
          />
        </Field>
        <Field label="Holds a security clearance">
          <Tristate
            value={profile.workAuthorization.hasSecurityClearance}
            onChange={(hasSecurityClearance) => patch("workAuthorization", { hasSecurityClearance })}
          />
        </Field>
        <Field label="Authorized without sponsorship in" hint="Two-letter country codes, such as US, CA.">
          <ListInput
            value={profile.workAuthorization.authorizedCountries}
            onChange={(authorizedCountries) => patch("workAuthorization", { authorizedCountries })}
          />
        </Field>
      </Section>

      <Section title="Roles and experience">
        <Field label="Role types" wide>
          <Checks
            options={ROLE_TYPES}
            value={profile.targeting.roleTypes}
            onChange={(roleTypes) => patch("targeting", { roleTypes })}
          />
        </Field>
        <Field label="Professional experience, in years">
          <Input
            type="number"
            min={0}
            max={60}
            step={0.5}
            value={profile.experience.professionalYears ?? ""}
            onChange={(event) =>
              patch("experience", { professionalYears: event.target.value === "" ? null : Number(event.target.value) })
            }
          />
        </Field>
      </Section>

      <Section title="Location">
        <Field label="Countries you will work in" hint="Two-letter codes.">
          <ListInput value={profile.location.allowedCountries} onChange={(allowedCountries) => patch("location", { allowedCountries })} />
        </Field>
        <Field label="Preferred states or regions" hint="Such as WA.">
          <ListInput value={profile.location.preferredRegions} onChange={(preferredRegions) => patch("location", { preferredRegions })} />
        </Field>
        <Field label="Preferred cities">
          <ListInput value={profile.location.preferredCities} onChange={(preferredCities) => patch("location", { preferredCities })} />
        </Field>
        <Field label="Willing to relocate">
          <Select
            value={profile.location.willingToRelocate ? "yes" : "no"}
            options={[
              ["yes", "Yes"],
              ["no", "No"],
            ]}
            onChange={(value) => patch("location", { willingToRelocate: value === "yes" })}
          />
        </Field>
        <Field label="Work modes" wide>
          <Checks options={WORK_MODES} value={profile.location.workModes} onChange={(workModes) => patch("location", { workModes })} />
        </Field>
      </Section>

      <div className="sticky bottom-0 -mx-2 flex items-center gap-3 border-t bg-background/90 px-2 py-3 backdrop-blur">
        <Button type="submit" disabled={!dirty || saving}>
          {saving ? <Loader2 className="animate-spin" /> : <Save />} Save and recheck eligibility
        </Button>
        {dirty ? (
          <Button type="button" variant="ghost" disabled={saving} onClick={() => setProfile(saved)}>
            Discard changes
          </Button>
        ) : (
          <span className="text-xs text-muted-foreground">Saved as version {savedVersion.slice(0, 8)}</span>
        )}
      </div>
    </form>
  );
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
        {note ? <p className="mt-0.5 text-sm text-muted-foreground">{note}</p> : null}
      </div>
      <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">{children}</div>
    </section>
  );
}

function Field({ label, hint, wide, children }: { label: string; hint?: string; wide?: boolean; children: ReactNode }) {
  return (
    <label className={wide ? "block space-y-1.5 sm:col-span-2" : "block space-y-1.5"}>
      <span className="block text-sm font-medium">{label}</span>
      {children}
      {hint ? <span className="block text-xs text-muted-foreground">{hint}</span> : null}
    </label>
  );
}

const SELECT_CLASS = "h-9 w-full rounded-md border bg-transparent px-2 text-sm";

function Select<T extends string>({ value, options, onChange }: { value: T; options: Array<[T, string]>; onChange: (value: T) => void }) {
  return (
    <select value={value} onChange={(event) => onChange(event.target.value as T)} className={SELECT_CLASS}>
      {options.map(([option, label]) => (
        <option key={option} value={option}>
          {label}
        </option>
      ))}
    </select>
  );
}

/** Yes, no, or not set: an unset answer is reported as uncertain, never guessed. */
function Tristate({ value, onChange }: { value: boolean | null; onChange: (value: boolean | null) => void }) {
  return (
    <select
      value={value === null ? "" : value ? "yes" : "no"}
      onChange={(event) => onChange(event.target.value === "" ? null : event.target.value === "yes")}
      className={SELECT_CLASS}
    >
      <option value="yes">Yes</option>
      <option value="no">No</option>
      <option value="">Not set</option>
    </select>
  );
}

/** Edits a list as comma-separated text, keeping what is typed until blur. */
function ListInput({ value, onChange }: { value: string[]; onChange: (value: string[]) => void }) {
  const joined = value.join(", ");
  const [text, setText] = useState(joined);
  const [source, setSource] = useState(joined);
  if (source !== joined) {
    setSource(joined);
    setText(joined);
  }
  const commit = (next: string) =>
    onChange(
      next
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean)
    );
  return <Input value={text} onChange={(event) => setText(event.target.value)} onBlur={() => commit(text)} />;
}

function Checks<T extends string>({ options, value, onChange }: { options: Array<[T, string]>; value: T[]; onChange: (value: T[]) => void }) {
  return (
    <span className="flex flex-wrap gap-x-5 gap-y-2">
      {options.map(([option, label]) => (
        <label key={option} className="inline-flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="h-4 w-4 accent-primary"
            checked={value.includes(option)}
            onChange={(event) => onChange(event.target.checked ? [...value, option] : value.filter((entry) => entry !== option))}
          />
          {label}
        </label>
      ))}
    </span>
  );
}
