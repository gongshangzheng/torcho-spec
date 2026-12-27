import { describe, expect, it } from 'vitest';

import { getSkillTemplates } from '../../../src/core/shared/skill-generation.js';
import {
  CORE_WORKFLOWS,
  getProfileWorkflows,
} from '../../../src/core/profiles.js';

describe('workflow handoffs with custom profiles', () => {
  it('installs only the single tspec router skill regardless of workflow filter', () => {
    const allSkills = getSkillTemplates();
    expect(allSkills).toHaveLength(1);
    expect(allSkills[0].dirName).toBe('tspec');
    expect(allSkills[0].workflowId).toBe('router');
    expect(allSkills[0].template.instructions).toContain('tspec');
    expect(allSkills[0].template.instructions).not.toContain('| `/opsx:ff');
    expect(getSkillTemplates(['propose', 'apply'])).toEqual([]);
    expect(getSkillTemplates(['router'])).toHaveLength(1);
  });
  it('keeps the core profile as the default workflow set', () => {
    expect([...getProfileWorkflows('core')].sort()).toEqual([...CORE_WORKFLOWS].sort());
  });

  // Archiving merges delta specs into main specs, which is the sync workflow's
  // job. Selecting archive in a custom profile pulls sync in with it.
  it('injects sync for a custom profile that selects archive', () => {
    expect(getProfileWorkflows('custom', ['archive'])).toContain('sync');
    expect(getProfileWorkflows('custom', ['bulk-archive'])).toContain('sync');
  });
});
