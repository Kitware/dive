import {
  createRouter, createWebHashHistory, type NavigationGuardNext, type RouteLocationNormalized,
} from 'vue-router';

import girderRest from './plugins/girder';
import defaultHomeRoute from './defaultHomeRoute';
import Home from './views/Home.vue';
import Jobs from './views/Jobs.vue';
import JobDetail from './views/JobDetail.vue';
import TrainedModels from './views/TrainedModels.vue';
import Scoring from './views/Scoring.vue';
import Query from './views/Query.vue';
import Review from './views/Review.vue';
import Login from './views/Login.vue';
import RouterPage from './views/RouterPage.vue';
import AdminPage from './views/AdminPage.vue';
import ViewerLoader from './views/ViewerLoader.vue';
import DataShared from './views/DataShared.vue';
import DataBrowser from './views/DataBrowser.vue';
import Summary from './views/Summary.vue';

export { default as defaultHomeRoute } from './defaultHomeRoute';

function beforeEnter(
  to: RouteLocationNormalized,
  from: RouteLocationNormalized,
  next: NavigationGuardNext,
) {
  if (!girderRest.user) {
    next({ name: 'login' });
  } else {
    next();
  }
}

function adminGuard(
  to: RouteLocationNormalized,
  from: RouteLocationNormalized,
  next: NavigationGuardNext,
) {
  if (!girderRest.user) {
    next({ name: 'login' });
  } else if (!girderRest.user.admin) {
    next(defaultHomeRoute());
  } else {
    next();
  }
}

function toArray(data: RouteLocationNormalized['query'][string]) {
  if (data && typeof data === 'string') {
    return [data];
  }
  return data;
}

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    {
      path: '/login',
      name: 'login',
      component: Login,
    },
    {
      path: '/viewer/:id',
      name: 'viewer',
      component: ViewerLoader,
      props: (route) => ({ ...route.params, comparisonSets: toArray(route.query.comparisonSets) }),
      beforeEnter,
    },
    {
      path: '/viewer/:id/set/:set',
      name: 'set viewer',
      component: ViewerLoader,
      props: (route) => ({ ...route.params, comparisonSets: toArray(route.query.comparisonSets) }),
      beforeEnter,
    },
    {
      path: '/viewer/:id/revision/:revision',
      name: 'revision viewer',
      component: ViewerLoader,
      props: true,
      beforeEnter,
    },
    {
      path: '/viewer/:id/set/:set/revision/:revision',
      name: 'revision set viewer',
      component: ViewerLoader,
      props: true,
      beforeEnter,
    },
    {
      path: '/',
      component: RouterPage,
      children: [
        {
          path: '/admin',
          name: 'admin',
          component: AdminPage,
          props: true,
          beforeEnter: adminGuard,
        },
        {
          path: 'jobs',
          name: 'jobs',
          component: Jobs,
          beforeEnter,
        },
        {
          path: 'jobs/:jobId',
          name: 'job',
          component: JobDetail,
          props: true,
          beforeEnter,
        },
        {
          path: 'trained-models',
          name: 'trained-models',
          component: TrainedModels,
          beforeEnter,
        },
        {
          path: 'query', name: 'query', component: Query, beforeEnter,
        },
        {
          path: 'scoring',
          name: 'scoring',
          component: Scoring,
          beforeEnter,
        },
        {
          path: 'review',
          name: 'review',
          component: Review,
          beforeEnter,
        },
        {
          path: '',
          component: Home,
          children: [
            {
              path: '',
              redirect: defaultHomeRoute,
            },
            {
              path: 'shared',
              name: 'shared',
              component: DataShared,
              beforeEnter,
            },
            {
              path: 'summary',
              name: 'summary',
              component: Summary,
              beforeEnter,
            },
            {
              // routeType is required: bare `/` is handled by the redirect above.
              path: ':routeType/:routeId?',
              name: 'home',
              component: DataBrowser,
              beforeEnter,
            },
          ],
        },
      ],
    },
  ],
});

export default router;
