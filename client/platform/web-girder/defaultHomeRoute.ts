import type { RouteLocationRaw } from 'vue-router';

import girderRest from './plugins/girder';

/**
 * Target for bare `/` and post-login navigation.
 *
 * Vue Router 4 does not match a nested `:routeType?/:routeId?` child against
 * bare `/`, so callers should use this (or the `/` redirect that wraps it)
 * instead of `push('/')` alone.
 */
export default function defaultHomeRoute(): RouteLocationRaw {
  if (girderRest.user) {
    return {
      name: 'home',
      params: {
        routeType: 'user',
        routeId: girderRest.user._id,
      },
    };
  }
  return { name: 'login' };
}
