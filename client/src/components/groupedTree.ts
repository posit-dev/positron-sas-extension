// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// One tree view that shows several lists as top-level groups, such as the
// background jobs, SAS jobs and schedules in a single "Jobs" view. Each list
// keeps its own TreeDataProvider; this view owns the TreeView, puts a group
// node above each list and hands each node to the provider it came from.
import {
  CancellationToken,
  Disposable,
  Event,
  EventEmitter,
  ProviderResult,
  ThemeIcon,
  TreeDataProvider,
  TreeItem,
  TreeItemCollapsibleState,
  TreeView,
  commands,
  window,
} from "vscode";

import { RootLayout, parentOf, rootLayout } from "./groupedTreeLayout";

/** A list in the view. */
export interface SectionSpec {
  id: string;
  label: string;
  /** Codicon of the group row. */
  icon?: string;
  /** Whether the list shows now, for example whether the server has it. */
  isAvailable(): boolean;
  /** Start the group open. Later, VS Code remembers what the user chose. */
  expanded?: boolean;
}

/** The provider of one list. */
export interface SectionProvider<T> {
  readonly onDidChangeTreeData?: Event<T | T[] | undefined | null | void>;
  getChildren(element?: T): ProviderResult<T[]>;
  getTreeItem(element: T): TreeItem | Thenable<TreeItem>;
  getParent?(element: T): ProviderResult<T>;
  resolveTreeItem?(
    item: TreeItem,
    element: T,
    token: CancellationToken,
  ): ProviderResult<TreeItem>;
}

/** What a list uses instead of a TreeView of its own. */
export interface TreeHost<T> {
  /** Whether the view is visible, for polling. */
  readonly visible: boolean;
  readonly onDidChangeVisibility: Event<unknown>;
  /** Show an item of this list, opening its group. */
  reveal(
    element: T,
    options?: { select?: boolean; focus?: boolean; expand?: boolean },
  ): Promise<void>;
  /** The text after the group's name, such as "All users". */
  setDescription(text: string | undefined): void;
  /** Connect the list's provider. */
  attach(provider: SectionProvider<T>): Disposable;
}

/** The row above a list. One object per list, so its identity is stable. */
interface GroupNode {
  readonly groupId: string;
}

/**
 * Whether a command was invoked from a group row. A button on the row passes
 * the row as the first argument, where the view's title bar passed nothing.
 */
export const isGroupRow = (value: unknown): boolean =>
  !!value && typeof value === "object" && "groupId" in value;

interface Section {
  spec: SectionSpec;
  group: GroupNode;
  provider?: SectionProvider<object>;
  description?: string;
}

type Node = object;

const isGroup = (node: Node, sections: Section[]): node is GroupNode =>
  sections.some((section) => section.group === node);

export class GroupedTreeView implements TreeDataProvider<Node>, Disposable {
  readonly treeView: TreeView<Node>;
  private readonly sections: Section[] = [];
  /** The list each node came from. */
  private readonly owners = new WeakMap<Node, Section>();
  private readonly changed = new EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly disposables: Disposable[] = [];

  constructor(
    private readonly viewId: string,
    options: { canSelectMany?: boolean; showCollapseAll?: boolean } = {},
  ) {
    this.treeView = window.createTreeView(viewId, {
      treeDataProvider: this,
      ...options,
    });
    this.disposables.push(this.treeView, this.changed);
  }

  /** Add a list. Its provider connects through the returned host. */
  addSection<T extends object>(spec: SectionSpec): TreeHost<T> {
    const section: Section = { spec, group: { groupId: spec.id } };
    this.sections.push(section);
    const view = this.treeView;
    return {
      get visible() {
        return view.visible;
      },
      onDidChangeVisibility: view.onDidChangeVisibility,
      reveal: async (element, options) => {
        this.owners.set(element, section);
        await view.reveal(element, options);
      },
      setDescription: (text) => {
        section.description = text;
        this.fireSection(section);
      },
      attach: (provider) => {
        section.provider = provider;
        const listener = provider.onDidChangeTreeData?.((changed) => {
          if (!changed) {
            this.fireSection(section);
          } else {
            (Array.isArray(changed) ? changed : [changed]).forEach((node) =>
              this.changed.fire(node),
            );
          }
        });
        return {
          dispose: () => {
            listener?.dispose();
            section.provider = undefined;
          },
        };
      },
    };
  }

  /** Re-read which lists are available, after a server check. */
  refreshGroups(): void {
    this.changed.fire(undefined);
  }

  /** Show the view with a list's group opened. */
  async focusSection(id: string): Promise<void> {
    await commands.executeCommand(`${this.viewId}.focus`);
    const section = this.sections.find((s) => s.spec.id === id);
    if (section && this.layout().kind === "groups") {
      await this.treeView.reveal(section.group, {
        select: false,
        focus: true,
        expand: true,
      });
    }
  }

  private layout(): RootLayout {
    return rootLayout(
      this.sections.map((s) => ({
        id: s.spec.id,
        available: s.spec.isAvailable(),
      })),
    );
  }

  /** Redraw a list: its group, or the whole view when it shows ungrouped. */
  private fireSection(section: Section): void {
    this.changed.fire(
      this.layout().kind === "groups" ? section.group : undefined,
    );
  }

  private async childrenOf(section: Section, element?: Node): Promise<Node[]> {
    const children = (await section.provider?.getChildren(element)) ?? [];
    children.forEach((child) => this.owners.set(child, section));
    return children;
  }

  async getChildren(element?: Node): Promise<Node[]> {
    if (!element) {
      const layout = this.layout();
      if (layout.kind === "flat") {
        const section = this.sections.find((s) => s.spec.id === layout.id);
        return section ? this.childrenOf(section) : [];
      }
      if (layout.kind === "empty") {
        return [];
      }
      return this.sections
        .filter((s) => layout.ids.includes(s.spec.id))
        .map((s) => s.group);
    }
    const group = this.sections.find((s) => s.group === element);
    if (group) {
      return this.childrenOf(group);
    }
    const owner = this.owners.get(element);
    return owner ? this.childrenOf(owner, element) : [];
  }

  async getTreeItem(element: Node): Promise<TreeItem> {
    const group = this.sections.find((s) => s.group === element);
    if (group) {
      const item = new TreeItem(
        group.spec.label,
        group.spec.expanded
          ? TreeItemCollapsibleState.Expanded
          : TreeItemCollapsibleState.Collapsed,
      );
      item.id = `group:${group.spec.id}`;
      item.contextValue = `;jobsGroup;${group.spec.id};`;
      item.description = group.description;
      item.iconPath = group.spec.icon
        ? new ThemeIcon(group.spec.icon)
        : undefined;
      return item;
    }
    const owner = this.owners.get(element);
    if (!owner?.provider) {
      return new TreeItem("");
    }
    return owner.provider.getTreeItem(element);
  }

  async getParent(element: Node): Promise<Node | undefined> {
    if (isGroup(element, this.sections)) {
      return undefined;
    }
    const owner = this.owners.get(element);
    if (!owner) {
      return undefined;
    }
    const ownParent = (await owner.provider?.getParent?.(element)) ?? undefined;
    if (ownParent) {
      this.owners.set(ownParent, owner);
    }
    return parentOf<Node>(ownParent, owner.group, this.layout());
  }

  resolveTreeItem(
    item: TreeItem,
    element: Node,
    token: CancellationToken,
  ): ProviderResult<TreeItem> {
    const owner = this.owners.get(element);
    return owner?.provider?.resolveTreeItem
      ? owner.provider.resolveTreeItem(item, element, token)
      : item;
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }
}
