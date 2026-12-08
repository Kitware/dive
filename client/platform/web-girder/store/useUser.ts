/* eslint-disable import/prefer-default-export -- singleton composable store */
import { merge } from 'lodash';
import { ref } from 'vue';

import type { UserState } from './types';

const user = ref<UserState['user']>(null);

export function useUser() {
  function getUser(): UserState['user'] {
    return user.value;
  }

  function setUser(next: UserState['user']): void {
    user.value = next;
  }

  async function loadUser(): Promise<void> {
    // Loaded on demand: shared components (AttributeValueColors) read `user`, and
    // the desktop renderer must not pull in girder_web_components.
    const { default: girderRest } = await import('../plugins/girder');
    const data = await girderRest.fetchUser();
    user.value = merge({}, user.value, data as object);
  }

  return {
    user,
    getUser,
    setUser,
    loadUser,
  };
}
