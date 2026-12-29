import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { RouteLocationNormalizedLoaded } from 'vue-router';

import eventBus from 'platform/web-girder/eventBus';
import { MultiType, VideoType } from '../../../dive-common/constants';

import * as api from '../api';
import * as configurationService from '../api/configuration.service';
import girderRest from '../plugins/girder';
import notificationBus from '../plugins/notifications';

import { bindWebGirderRouter, useLocation } from './useLocation';
import { BrandCacheKey, useBrand } from './useBrand';
import { useConfig } from './useConfig';
import { useDataset } from './useDataset';
import {
  initJobs, syncJobs, updateJobFromMessage, useJobs,
} from './useJobs';
import { useUser } from './useUser';

function resetAllStoreState() {
  const user = useUser();
  user.setUser(null);

  const brand = useBrand();
  brand.setBrandData({
    name: 'DIVE',
    vuetify: null,
    favicon: undefined,
    logo: brand.getBrandData().logo,
    loginMessage: '',
    alertMessage: '',
    trainingMessage: '',
  });

  const config = useConfig();
  config.setCapabilities({
    distributedWorkerEnabled: false,
    pipelinesEnabled: false,
    trainingEnabled: false,
    jobsDisabled: false,
    jobsDisabledMessage: 'Updates will be happening soon, we are disabling jobs until after the updates',
    maxTrainingHours: null,
  });

  const dataset = useDataset();
  dataset.setMeta(null);

  const location = useLocation();
  location.setLocation(null);
  location.setSelected([]);

  const jobs = useJobs();
  jobs.jobIds.value = {};
  jobs.datasetStatus.value = {};
  jobs.datasetJobs.value = {};
  jobs.completeJobsInfo.value = {};
}

describe('web-girder store composables', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetAllStoreState();
  });

  describe('useUser', () => {
    it('setUser and getUser round-trip', () => {
      const { setUser, getUser } = useUser();
      const u = {
        admin: false,
        email: 'a@b.c',
        firstName: 'A',
        login: 'alice',
        lastName: 'B',
        status: 'active',
      };
      setUser(u);
      expect(getUser()).toEqual(u);
    });

    it('loadUser merges fetchUser result into user', async () => {
      const partial = {
        admin: true,
        email: 'x@y.z',
        firstName: 'X',
        login: 'bob',
        lastName: 'Y',
        status: 'active',
      };
      vi.spyOn(girderRest, 'fetchUser').mockResolvedValue(partial as never);
      useUser().setUser({
        admin: false,
        email: '',
        firstName: '',
        login: 'bob',
        lastName: '',
        status: 'active',
      });
      await useUser().loadUser();
      expect(useUser().getUser()).toMatchObject({
        login: 'bob',
        admin: true,
        email: 'x@y.z',
      });
    });
  });

  describe('useConfig', () => {
    it('setCapabilities maps API flags', async () => {
      vi.spyOn(configurationService, 'getConfig').mockResolvedValue({
        data: {
          distributedWorker: true,
          pipelinesEnabled: true,
          trainingEnabled: false,
          jobsDisabled: true,
          jobsDisabledMessage: 'Maintenance in progress',
        },
      } as never);
      await useConfig().loadConfig();
      expect(useConfig().getDistributedWorkerEnabled()).toBe(true);
      expect(useConfig().getPipelinesEnabled()).toBe(true);
      expect(useConfig().getTrainingEnabled()).toBe(false);
      expect(useConfig().getJobsDisabled()).toBe(true);
      expect(useConfig().getJobsDisabledMessage()).toBe('Maintenance in progress');
    });
  });

  describe('useBrand', () => {
    it('setBrandData merges partial brand', () => {
      const brand = useBrand();
      brand.setBrandData({ name: 'Test Brand' });
      expect(brand.getBrandData().name).toBe('Test Brand');
    });

    it('loadBrand applies API response', async () => {
      vi.spyOn(api, 'getBrandData').mockResolvedValue({
        data: {
          name: 'From API',
          vuetify: null,
          favicon: undefined,
          logo: '',
          loginMessage: '',
          alertMessage: '',
          trainingMessage: '',
        },
      } as never);
      await useBrand().loadBrand();
      expect(useBrand().getBrandData().name).toBe('From API');
    });

    it('remembers the brand so the next page load can title itself before the API answers', () => {
      useBrand().setBrandData({ name: 'VIAME', favicon: '/viame.ico' });
      expect(JSON.parse(localStorage.getItem(BrandCacheKey) || '{}')).toEqual({
        name: 'VIAME', favicon: '/viame.ico',
      });
    });
  });

  describe('useLocation', () => {
    it('setLocationFromRoute hydrates from route params', async () => {
      const route = {
        name: 'home',
        params: { routeType: 'collections' },
      } as unknown as RouteLocationNormalizedLoaded;
      await useLocation().setLocationFromRoute(route);
      expect(useLocation().getLocation()).toEqual({ type: 'collections' });
    });

    it('hydrate loads unnamed folder via getFolder', async () => {
      vi.spyOn(api, 'getFolder').mockResolvedValue({
        data: {
          _id: 'f1',
          _modelType: 'folder',
          name: 'Hydrated',
        },
      } as never);
      await useLocation().hydrate({
        _id: 'f1',
        _modelType: 'folder',
      } as never);
      const loc = useLocation().getLocation() as { name?: string };
      expect(loc?.name).toBe('Hydrated');
    });

    it('setRouteFromLocation skips push for auxiliary under annotate folder', async () => {
      const push = vi.fn().mockResolvedValue(undefined);
      bindWebGirderRouter({ push } as never);
      const locApi = useLocation();
      locApi.setLocation({
        _id: 'ds',
        _modelType: 'folder',
        name: 'D',
        meta: { annotate: true },
      } as never);
      await locApi.setRouteFromLocation({
        _id: 'aux',
        _modelType: 'folder',
        name: 'auxiliary',
      } as never);
      expect(push).not.toHaveBeenCalled();
    });

    it('setRouteFromLocation pushes route when bound', async () => {
      const push = vi.fn().mockResolvedValue(undefined);
      bindWebGirderRouter({ push } as never);
      await useLocation().setRouteFromLocation({ type: 'users' });
      expect(push).toHaveBeenCalledWith('/users');
    });
  });

  describe('useDataset', () => {
    it('loadDataset merges metadata and hydrates parent location', async () => {
      vi.spyOn(api, 'getFolder').mockImplementation(async (id: string) => {
        if (id === 'ds1') {
          return {
            data: {
              parentId: 'p1',
              parentCollection: 'folder',
            },
          } as never;
        }
        if (id === 'p1') {
          return {
            data: {
              _id: 'p1',
              _modelType: 'folder',
              name: 'Parent',
            },
          } as never;
        }
        throw new Error(`unexpected getFolder(${id})`);
      });
      vi.spyOn(api, 'getDataset').mockResolvedValue({
        data: {
          id: 'ds1',
          type: VideoType,
          name: 'N',
          fps: 30,
          imageData: [],
          createdAt: '',
          subType: null,
          multiCamMedia: null,
          annotate: true,
        },
      } as never);
      vi.spyOn(api, 'getDatasetMedia').mockResolvedValue({
        data: {
          video: { url: 'http://video' },
        },
      } as never);

      const meta = await useDataset().loadDataset('ds1');
      expect(meta.type).toBe(VideoType);
      expect(meta.videoUrl).toBe('http://video');
      const parent = useLocation().getLocation() as { _id?: string; name?: string };
      expect(parent._id).toBe('p1');
      expect(parent.name).toBe('Parent');
    });

    it('loadDataset loads multi type parent with multiCamMedia', async () => {
      vi.spyOn(api, 'resolveDatasetFolderId').mockResolvedValue({
        folderId: 'm1',
        compositeId: null,
      });
      vi.spyOn(api, 'getFolder').mockImplementation(async (id: string) => {
        if (id === 'm1') {
          return {
            data: {
              parentId: 'p1',
              parentCollection: 'folder',
            },
          } as never;
        }
        if (id === 'p1') {
          return {
            data: {
              _id: 'p1',
              _modelType: 'folder',
              name: 'Parent',
            },
          } as never;
        }
        throw new Error(`unexpected getFolder(${id})`);
      });
      vi.spyOn(api, 'getDataset').mockResolvedValue({
        data: {
          id: 'm1',
          type: MultiType,
          name: 'Stereo',
          fps: 5,
          imageData: [],
          createdAt: '',
          subType: 'stereo',
          multiCamMedia: {
            defaultDisplay: 'left',
            cameras: {
              left: { type: 'image-sequence', imageData: [], videoUrl: '' },
              right: { type: 'image-sequence', imageData: [], videoUrl: '' },
            },
          },
          annotate: true,
        },
      } as never);
      vi.spyOn(api, 'getDatasetMedia').mockResolvedValue({
        data: { imageData: [] },
      } as never);

      const meta = await useDataset().loadDataset('m1');
      expect(meta.type).toBe(MultiType);
      expect(meta.subType).toBe('stereo');
      expect(meta.multiCamMedia?.defaultDisplay).toBe('left');
      expect(meta.imageData).toEqual([]);
      expect(meta.videoUrl).toBeUndefined();
      const browseLocation = useLocation().getLocation() as { _id?: string; name?: string };
      expect(browseLocation._id).toBe('p1');
      expect(browseLocation.name).toBe('Parent');
    });

    it('loadDataset composite id does not overwrite parent meta in store', async () => {
      const { loadDataset, meta } = useDataset();
      vi.spyOn(api, 'resolveDatasetFolderId').mockImplementation(async (datasetId: string) => {
        if (datasetId === 'm1') {
          return { folderId: 'm1', compositeId: null };
        }
        if (datasetId === 'm1/cam2') {
          return { folderId: 'child2', compositeId: 'm1/cam2' };
        }
        throw new Error(`unexpected resolve ${datasetId}`);
      });
      vi.spyOn(api, 'getFolder').mockImplementation(async (id: string) => {
        if (id === 'child2') {
          return {
            data: { parentId: 'm1', parentCollection: 'folder' },
          } as never;
        }
        if (id === 'm1') {
          return {
            data: {
              _id: 'm1',
              _modelType: 'folder',
              parentId: 'p1',
              parentCollection: 'folder',
              name: 'Multi',
            },
          } as never;
        }
        if (id === 'p1') {
          return {
            data: { _id: 'p1', _modelType: 'folder', name: 'Parent' },
          } as never;
        }
        throw new Error(`unexpected getFolder(${id})`);
      });
      vi.spyOn(api, 'getDataset').mockImplementation(async () => ({
        data: {
          id: 'm1',
          type: MultiType,
          name: 'Multi',
          fps: 5,
          imageData: [],
          createdAt: '',
          subType: 'multicam',
          multiCamMedia: {
            defaultDisplay: 'cam1',
            cameraOrder: ['cam1', 'cam2', 'cam3'],
            cameras: {
              cam1: { type: 'image-sequence', imageData: [], videoUrl: '' },
              cam2: { type: 'image-sequence', imageData: [], videoUrl: '' },
              cam3: { type: 'image-sequence', imageData: [], videoUrl: '' },
            },
          },
          annotate: true,
        },
      }) as never);
      vi.spyOn(api, 'getDatasetMedia').mockResolvedValue({ data: { imageData: [] } } as never);

      await loadDataset('m1');
      expect(meta.value?.type).toBe(MultiType);

      vi.spyOn(api, 'getDataset').mockResolvedValue({
        data: {
          id: 'm1/cam2',
          type: VideoType,
          name: 'cam2',
          fps: 5,
          imageData: [],
          createdAt: '',
          subType: null,
          multiCamMedia: null,
          annotate: true,
        },
      } as never);
      vi.spyOn(api, 'getDatasetMedia').mockResolvedValue({
        data: { video: { url: 'http://cam2' } },
      } as never);

      const childMeta = await loadDataset('m1/cam2');
      expect(childMeta.type).toBe(VideoType);
      expect(meta.value?.type).toBe(MultiType);
      expect(meta.value?.multiCamMedia?.cameraOrder).toEqual(['cam1', 'cam2', 'cam3']);
      const browseLocation = useLocation().getLocation() as { _id?: string; name?: string };
      expect(browseLocation._id).toBe('p1');
      expect(browseLocation.name).toBe('Parent');
    });

    it('loadDataset composite id primes parent meta when store is empty', async () => {
      const { loadDataset, meta, setMeta } = useDataset();
      setMeta(null);
      vi.spyOn(api, 'resolveDatasetFolderId').mockResolvedValue({
        folderId: 'child1',
        compositeId: 'm1/left',
      });
      vi.spyOn(api, 'getFolder').mockImplementation(async (id: string) => {
        if (id === 'child1') {
          return {
            data: { parentId: 'm1', parentCollection: 'folder' },
          } as never;
        }
        if (id === 'm1') {
          return {
            data: {
              _id: 'm1',
              _modelType: 'folder',
              parentId: 'p1',
              parentCollection: 'folder',
              name: 'Stereo',
            },
          } as never;
        }
        if (id === 'p1') {
          return {
            data: { _id: 'p1', _modelType: 'folder', name: 'Parent' },
          } as never;
        }
        throw new Error(`unexpected getFolder(${id})`);
      });
      vi.spyOn(api, 'getDataset').mockResolvedValue({
        data: {
          id: 'm1',
          type: MultiType,
          name: 'Stereo',
          fps: 5,
          imageData: [],
          createdAt: '',
          subType: 'stereo',
          multiCamMedia: {
            defaultDisplay: 'left',
            cameras: { left: {}, right: {} },
          },
          annotate: true,
        },
      } as never);
      vi.spyOn(api, 'getDatasetMedia').mockResolvedValue({
        data: { imageData: [{ url: 'x' }] },
      } as never);

      await loadDataset('m1/left');
      expect(meta.value?.subType).toBe('stereo');
      expect(meta.value?.type).toBe(MultiType);
      const browseLocation = useLocation().getLocation() as { _id?: string; name?: string };
      expect(browseLocation._id).toBe('p1');
      expect(browseLocation.name).toBe('Parent');
    });

    describe('when only the dataset is shared', () => {
      const denied = (id: string) => Object.assign(
        new Error(`Read access denied for folder ${id}`),
        { isAxiosError: true, response: { status: 403 } },
      );
      const folders: Record<string, Record<string, unknown>> = {
        ds1: {
          _id: 'ds1', _modelType: 'folder', name: 'Shared', parentId: 'private', parentCollection: 'folder',
        },
        rig: {
          _id: 'rig', _modelType: 'folder', name: 'Rig', parentId: 'private', parentCollection: 'folder',
        },
        left: {
          _id: 'left', _modelType: 'folder', name: 'left', parentId: 'rig', parentCollection: 'folder',
        },
        inCollection: {
          _id: 'inCollection', _modelType: 'folder', name: 'Top', parentId: 'c1', parentCollection: 'collection',
        },
      };

      beforeEach(() => {
        vi.spyOn(api, 'resolveDatasetFolderId').mockImplementation(async (id: string) => (
          id === 'rig/left'
            ? { folderId: 'left', compositeId: id }
            : { folderId: id, compositeId: null }
        ));
        vi.spyOn(api, 'getFolder').mockImplementation(async (id: string) => {
          if (!folders[id]) {
            throw denied(id);
          }
          return { data: folders[id] } as never;
        });
        vi.spyOn(api, 'getDataset').mockImplementation(async (id: string) => ({
          data: { id, type: id === 'rig' ? MultiType : VideoType, subType: null },
        }) as never);
        vi.spyOn(api, 'getDatasetMedia').mockResolvedValue({ data: { imageData: [] } } as never);
      });

      it.each([
        ['a dataset', 'ds1', 'ds1'],
        ['a multicam dataset', 'rig', 'rig'],
        ['a single camera of a multicam dataset', 'rig/left', 'rig'],
      ])('opens %s and browses to its own folder', async (_, datasetId, browseId) => {
        const loaded = await useDataset().loadDataset(datasetId);
        expect(loaded.id).toBe(datasetId);
        expect(useLocation().getLocation()).toEqual(folders[browseId]);
        expect(useLocation().locationRoute.value).toBe(`/folder/${browseId}`);
      });

      it('opens a dataset at the top of a private collection', async () => {
        vi.spyOn(api, 'getCollectionOrUser').mockRejectedValue(denied('c1'));
        await useDataset().loadDataset('inCollection');
        expect(useLocation().getLocation()).toEqual(folders.inCollection);
      });

      it('browses to the collection when it is readable', async () => {
        const collection = { _id: 'c1', _modelType: 'collection', name: 'Surveys' };
        vi.spyOn(api, 'getCollectionOrUser').mockResolvedValue({ data: collection } as never);
        await useDataset().loadDataset('inCollection');
        expect(useLocation().getLocation()).toEqual(collection);
      });

      it.each(['getFolder', 'getDataset', 'getDatasetMedia'] as const)(
        'still fails when %s is denied for the dataset itself',
        async (method) => {
          vi.spyOn(api, method).mockRejectedValue(denied('ds1'));
          await expect(useDataset().loadDataset('ds1')).rejects.toThrow('Read access denied for folder ds1');
          expect(useLocation().getLocation()).toBeNull();
        },
      );
    });

    describe('switching from a stereo dataset', () => {
      const stereoMeta = { id: 'stereo1', type: MultiType, subType: 'stereo' };
      const videoMeta = { id: 'video1', type: VideoType, subType: null };

      beforeEach(() => {
        vi.spyOn(api, 'resolveDatasetFolderId').mockImplementation(
          async (id: string) => ({ folderId: id, compositeId: null }),
        );
        vi.spyOn(api, 'getFolder').mockImplementation(async (id: string) => ({
          data: {
            _id: id, _modelType: 'folder', parentId: 'p1', parentCollection: 'folder',
          },
        }) as never);
        vi.spyOn(api, 'getDatasetMedia').mockResolvedValue({ data: { imageData: [] } } as never);
      });

      it('drops the stereo meta before the next dataset has loaded', async () => {
        vi.spyOn(api, 'getDataset').mockImplementation(
          async (id: string) => ({ data: id === 'stereo1' ? stereoMeta : videoMeta }) as never,
        );
        const { loadDataset, meta } = useDataset();
        await loadDataset('stereo1');
        expect(meta.value?.subType).toBe('stereo');

        const pending = loadDataset('video1');
        // Synchronous: the viewer's first render must not see the stereo subType.
        expect(meta.value).toBeNull();
        await pending;
        expect(meta.value?.id).toBe('video1');
      });

      it('keeps the meta while the same dataset reloads', async () => {
        vi.spyOn(api, 'getDataset').mockResolvedValue({ data: stereoMeta } as never);
        const { loadDataset, meta } = useDataset();
        await loadDataset('stereo1');
        const pending = loadDataset('stereo1');
        expect(meta.value?.subType).toBe('stereo');
        await pending;
      });

      it('ignores a stereo response that arrives after the switch', async () => {
        let finishStereo: (value: unknown) => void = () => {};
        vi.spyOn(api, 'getDataset').mockImplementation((id: string) => (id === 'stereo1'
          ? new Promise((resolve) => { finishStereo = resolve; })
          : Promise.resolve({ data: videoMeta })) as never);
        const { loadDataset, meta } = useDataset();
        const stereo = loadDataset('stereo1');
        await loadDataset('video1');
        finishStereo({ data: stereoMeta });
        await stereo;
        expect(meta.value?.id).toBe('video1');
      });
    });
  });

  describe('useJobs', () => {
    it('setJobState and runningJobIds track running status', () => {
      const jobs = useJobs();
      jobs.setJobState({ jobId: 'j1', value: 2 });
      expect(jobs.getRunningJobIds()).toBe(true);
      jobs.setJobState({ jobId: 'j1', value: 3 });
      expect(jobs.getRunningJobIds()).toBe(false);
    });

    it('getDatasetRunningState returns job link while running', () => {
      const jobs = useJobs();
      jobs.setDatasetStatus({ datasetId: 'd1', status: 2, jobId: 'job99' });
      expect(jobs.getDatasetRunningState('d1')).toBe('/#/jobs/job99');
    });

    it('keeps Processing while a sibling parent-scoped job is still running', () => {
      const jobs = useJobs();
      // Multicam: finalize + left/right split all share the parent dataset id.
      jobs.setDatasetStatus({ datasetId: 'parent', status: 2, jobId: 'finalize' });
      jobs.setDatasetStatus({ datasetId: 'parent', status: 2, jobId: 'split-left' });
      jobs.setDatasetStatus({ datasetId: 'parent', status: 2, jobId: 'split-right' });

      jobs.setDatasetStatus({ datasetId: 'parent', status: 3, jobId: 'split-left' });
      expect(jobs.getDatasetRunningState('parent')).toBeTruthy();
      expect(jobs.datasetStatus.value.parent.jobId).not.toBe('split-left');

      jobs.setDatasetStatus({ datasetId: 'parent', status: 3, jobId: 'split-right' });
      expect(jobs.getDatasetRunningState('parent')).toBe('/#/jobs/finalize');
      expect(jobs.datasetStatus.value.parent).toEqual({ jobId: 'finalize', status: 2 });

      jobs.setDatasetStatus({ datasetId: 'parent', status: 3, jobId: 'finalize' });
      expect(jobs.getDatasetRunningState('parent')).toBe(false);
    });

    it('defers completeJobsInfo until every parent-scoped job is terminal', () => {
      updateJobFromMessage({
        _id: 'finalize',
        status: 2,
        dataset_id: 'parent',
        type: 'convert',
        title: 'Finalizing multicam',
      } as never);
      updateJobFromMessage({
        _id: 'split-left',
        status: 3,
        dataset_id: 'parent',
        type: 'convert',
        title: 'Splitting left',
      } as never);
      expect(useJobs().getDatasetCompleteJobs('parent')).toBe(false);
      expect(useJobs().getDatasetRunningState('parent')).toBe('/#/jobs/finalize');

      updateJobFromMessage({
        _id: 'finalize',
        status: 3,
        dataset_id: 'parent',
        type: 'convert',
        title: 'Finalizing multicam',
      } as never);
      expect(useJobs().getDatasetCompleteJobs('parent')).toMatchObject({
        type: 'convert',
        title: 'Finalizing multicam',
        success: true,
      });
    });

    it('records the job id and whether a finished job was canceled', () => {
      updateJobFromMessage({
        _id: 'failed-job', status: 4, dataset_id: 'd-failed', type: 'pipelines', title: 'P',
      } as never);
      expect(useJobs().getDatasetCompleteJobs('d-failed')).toMatchObject({
        success: false, jobId: 'failed-job', canceled: false,
      });
      updateJobFromMessage({
        _id: 'canceled-job', status: 5, dataset_id: 'd-canceled', type: 'pipelines', title: 'P',
      } as never);
      expect(useJobs().getDatasetCompleteJobs('d-canceled')).toMatchObject({
        success: false, jobId: 'canceled-job', canceled: true,
      });
    });

    it('setCompleteJobsInfo and removeCompleteJob', () => {
      const jobs = useJobs();
      jobs.setCompleteJobsInfo({
        datasetId: 'd1',
        type: 'pipelines',
        title: 'T',
        success: true,
      });
      expect(jobs.getDatasetCompleteJobs('d1')).toMatchObject({ type: 'pipelines', success: true });
      jobs.removeCompleteJob({ datasetId: 'd1' });
      expect(jobs.getDatasetCompleteJobs('d1')).toBe(false);
    });
  });

  describe('initJobs', () => {
    it('fetches running jobs and subscribes to job status messages', async () => {
      const job = {
        _id: 'job1',
        status: 2,
        dataset_id: 'ds1',
        type: 'pipelines',
        title: 'P',
      };
      vi.spyOn(girderRest, 'get').mockResolvedValue({ data: [job] } as never);
      vi.spyOn(notificationBus, 'on').mockImplementation(() => undefined);
      await initJobs();
      expect(girderRest.get).toHaveBeenCalled();
      expect(notificationBus.on).toHaveBeenCalledWith('message:job_status', expect.any(Function));
      expect(useJobs().getJobIds().job1).toBe(2);
    });

    it('asks for every non-terminal status, including worker and canceling states', async () => {
      vi.spyOn(girderRest, 'get').mockResolvedValue({ data: [] } as never);
      vi.spyOn(notificationBus, 'on').mockImplementation(() => undefined);
      await initJobs();
      const { statuses } = (vi.mocked(girderRest.get).mock.calls[0][1] as { params: { statuses: string } }).params;
      expect(JSON.parse(statuses).sort()).toEqual([0, 1, 2, 820, 821, 822, 823, 824]);
    });
  });

  describe('syncJobs', () => {
    it('picks up a job that finished while notifications were down from the job list', async () => {
      updateJobFromMessage({
        _id: 'missed', status: 2, dataset_id: 'dsMissed', type: 'pipelines', title: 'P',
      } as never);
      const finished = {
        _id: 'missed', status: 3, dataset_id: 'dsMissed', type: 'pipelines', title: 'P',
      };
      const get = vi.spyOn(girderRest, 'get').mockImplementation(((
        _url: string,
        config: { params: { statuses: string } },
      ) => Promise.resolve({
        data: JSON.parse(config.params.statuses).includes(3) ? [finished] : [],
      })) as never);
      const synced = vi.fn();
      eventBus.$on('jobs-synced', synced);
      await syncJobs();
      eventBus.$off('jobs-synced', synced);
      expect(get.mock.calls.every(([url]) => url === '/job')).toBe(true);
      expect(useJobs().getJobIds().missed).toBe(3);
      expect(useJobs().getDatasetRunningState('dsMissed')).toBe(false);
      expect(useJobs().getDatasetCompleteJobs('dsMissed')).toMatchObject({ success: true });
      expect(synced).toHaveBeenCalledTimes(1);
    });

    it('looks a job up by id when it is not among the recently finished', async () => {
      updateJobFromMessage({
        _id: 'old', status: 2, dataset_id: 'dsOld', type: 'pipelines', title: 'P',
      } as never);
      vi.spyOn(girderRest, 'get').mockImplementation(((url: string) => Promise.resolve({
        data: url === '/job' ? [] : {
          _id: 'old', status: 4, dataset_id: 'dsOld', type: 'pipelines', title: 'P',
        },
      })) as never);
      await syncJobs();
      expect(girderRest.get).toHaveBeenCalledWith('/job/old');
      expect(useJobs().getJobIds().old).toBe(4);
    });

    it('forgets a running job that no longer exists', async () => {
      updateJobFromMessage({
        _id: 'deleted', status: 2, dataset_id: 'dsDeleted', type: 'pipelines', title: 'P',
      } as never);
      vi.spyOn(girderRest, 'get').mockImplementation(((url: string) => (url === '/job'
        ? Promise.resolve({ data: [] })
        : Promise.reject(Object.assign(new Error('Invalid job id'), { response: { status: 400 } })))) as never);
      await syncJobs();
      expect('deleted' in useJobs().getJobIds()).toBe(false);
      expect(useJobs().getDatasetStatus().dsDeleted).toBeUndefined();
    });

    it('preserves a completion received while the active list is in flight', async () => {
      vi.spyOn(girderRest, 'get').mockResolvedValue({ data: [{ _id: 'fast', status: 2 }] } as never);
      const pending = syncJobs();
      updateJobFromMessage({ _id: 'fast', status: 3 } as never);
      await pending;
      expect(useJobs().getJobIds().fast).toBe(3);
    });

    it.each([408, 429, 503])('keeps a running job after HTTP %i', async (status) => {
      updateJobFromMessage({
        _id: 'offline', status: 2, dataset_id: 'dsOffline', type: 'pipelines', title: 'P',
      } as never);
      vi.spyOn(girderRest, 'get').mockImplementation(((url: string) => (url === '/job'
        ? Promise.resolve({ data: [] })
        : Promise.reject(Object.assign(new Error('Temporary error'), { response: { status } })))) as never);
      await syncJobs();
      expect(useJobs().getJobIds().offline).toBe(2);
    });
  });
});
