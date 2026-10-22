import { seedDefaultSearchProfiles } from "../src/lib/job-store";

process.stdout.write(`${JSON.stringify(seedDefaultSearchProfiles(), null, 2)}\n`);
