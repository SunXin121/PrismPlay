import type { CmsCategoryNode } from '@/types';

/**
 * Hierarchical category tree helpers mirroring `mtvpls/MoonTVPlus/src/lib/category-tree.ts`.
 * MacCMS v10 returns `type_pid` (`'0'` for top-level categories, parent `type_id` for subcategories);
 * flat sources fall back cleanly to a single row.
 */
export function isHierarchicalCategories(list: CmsCategoryNode[]): boolean {
  const ids = new Set(list.map((item) => item.id));
  return list.some((item) => Boolean(item.pid) && item.pid !== '0' && ids.has(item.pid));
}

export function getParentCategories(list: CmsCategoryNode[]): CmsCategoryNode[] {
  const ids = new Set(list.map((item) => item.id));
  return list.filter((item) => !item.pid || item.pid === '0' || !ids.has(item.pid));
}

export function getChildCategories(
  list: CmsCategoryNode[],
  parentId: string
): CmsCategoryNode[] {
  return list.filter((item) => item.pid === parentId);
}

export function pickDefaultCategorySelection(list: CmsCategoryNode[]): {
  parent: string;
  category: string;
} {
  if (list.length === 0) return { parent: '', category: '' };
  if (!isHierarchicalCategories(list)) {
    return { parent: '', category: list[0].id };
  }
  const parents = getParentCategories(list);
  if (parents.length === 0) {
    return { parent: '', category: list[0].id };
  }
  const firstParent = parents[0];
  const children = getChildCategories(list, firstParent.id);
  return {
    parent: firstParent.id,
    category: children.length > 0 ? children[0].id : firstParent.id,
  };
}
