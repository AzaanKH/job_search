// Review filter over the stored role type (eligibility.ts classifies it).
// Co-ops count as internships; contract and part-time roles show under All.

export type RoleKind = "all" | "internship" | "full_time";

export const ROLE_KINDS: RoleKind[] = ["all", "internship", "full_time"];

export const ROLE_KIND_LABELS: Record<RoleKind, string> = {
  all: "All",
  internship: "Internships",
  full_time: "Full-time",
};

export type RoleKindCounts = Record<RoleKind, number>;

export function parseRoleKind(value: string | null): RoleKind {
  if (!value) return "all";
  if (!ROLE_KINDS.includes(value as RoleKind)) throw new Error("Invalid role type");
  return value as RoleKind;
}

export function inRoleKind(roleType: string | null | undefined, kind: RoleKind) {
  if (kind === "all") return true;
  if (kind === "internship") return roleType === "internship" || roleType === "co_op";
  return roleType === "full_time";
}

export function countRoleKinds(roleTypes: Array<string | null | undefined>): RoleKindCounts {
  const counts: RoleKindCounts = { all: roleTypes.length, internship: 0, full_time: 0 };
  for (const roleType of roleTypes) {
    if (inRoleKind(roleType, "internship")) counts.internship++;
    else if (inRoleKind(roleType, "full_time")) counts.full_time++;
  }
  return counts;
}
