import BaseAnnotationStore, { InsertArgs, MarkChangesPending } from './BaseAnnotationStore';
import type { AnnotationId } from './BaseAnnotation';
import Group, { GroupMembers } from './Group';
import MultiMap from './MultiMap';
import type Track from './track';

export default class GroupStore extends BaseAnnotationStore<Group> {
  // fast reverse mapping of tracks to the collection of groups they are in.
  trackMap: MultiMap<AnnotationId, AnnotationId>;

  defaultGroup: [string, number];

  constructor({ markChangesPending, cameraName }:
    { markChangesPending: MarkChangesPending; cameraName: string }) {
    super({ markChangesPending, cameraName });
    this.trackMap = new MultiMap();
    this.defaultGroup = ['no-group', 1.0];
  }

  insert(group: Group, args?: InsertArgs) {
    super.insert(group, args);
    group.memberIds.forEach((id) => {
      this.trackMap.add(id, group.id);
    });
    group.setNotifier((params) => {
      super.notify(params);
      if (params.event === 'remove-members') {
        (params.oldValue as number[]).forEach((trackId) => {
          this.trackMap.remove(trackId, group.id);
        });
      } else if (params.event === 'members') {
        group.memberIds.forEach((id) => {
          this.trackMap.add(id, group.id);
        });
      }
    });
  }

  /**
   * Initialize a new group with members
   */
  add(members: Track[], defaultType: string) {
    const newId = this.getNewId();
    const begin = Math.min(...members.map((m) => m.begin));
    const end = Math.max(...members.map((m) => m.end));
    const memberMap: GroupMembers = {};
    members.forEach((m) => {
      memberMap[m.id] = {
        ranges: [[m.begin, m.end]],
      };
    });
    const group = new Group(newId, {
      begin,
      end,
      confidencePairs: [[defaultType, 1]],
      members: memberMap,
    });
    this.insert(group);
    return group;
  }

  protected detach(group: Group, disableNotifications: boolean): void {
    group.memberIds.forEach((id) => {
      this.trackMap.remove(id, group.id);
    });
    super.detach(group, disableNotifications);
  }

  /**
   * Notify the group store that tracks have been removed
   */
  tracksRemoved(trackIds: readonly AnnotationId[]) {
    const removedMembers = new Map<Group, AnnotationId[]>();
    trackIds.forEach((trackId) => {
      this.lookupGroups(trackId).forEach((group) => {
        const members = removedMembers.get(group);
        if (members) {
          members.push(trackId);
        } else {
          removedMembers.set(group, [trackId]);
        }
      });
    });
    const emptied: AnnotationId[] = [];
    removedMembers.forEach((members, group) => {
      /** Remove deleted tracks from group reference */
      group.removeMembers(members);
      if (group.memberIds.length === 0) {
        /** If you removed the last track, delete the group */
        emptied.push(group.id);
      }
    });
    this.removeMany(emptied);
  }

  lookupGroups(trackId: AnnotationId) {
    const groupIds = this.trackMap.get(trackId);
    if (groupIds) {
      return Array.from(groupIds).map((v) => this.get(v));
    }
    return [];
  }

  clearAll(): void {
    this.trackMap = new MultiMap();
    super.clearAll();
  }
}
