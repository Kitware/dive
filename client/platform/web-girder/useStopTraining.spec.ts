import {
  beforeEach, describe, expect, it, vi,
} from 'vitest';
import useStopTraining from './useStopTraining';

const prompt = vi.hoisted(() => vi.fn());
const stopTraining = vi.hoisted(() => vi.fn());

vi.mock('dive-common/vue-utilities/prompt-service', () => ({ usePrompt: () => ({ prompt }) }));
vi.mock('platform/web-girder/api', () => ({ stopTraining }));

describe('useStopTraining', () => {
  const refresh = vi.fn();
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('leaves the job running when declined', async () => {
    prompt.mockResolvedValue(false);
    await useStopTraining(refresh).stopTrainingJob('job1', 'Training');
    expect(stopTraining).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('stops the job and refreshes when confirmed', async () => {
    prompt.mockResolvedValue(true);
    await useStopTraining(refresh).stopTrainingJob('job1', 'Training');
    expect(stopTraining).toHaveBeenCalledWith('job1');
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('shows why the server refused, and refreshes', async () => {
    const message = 'Only a running training job can be stopped early';
    prompt.mockResolvedValue(true);
    stopTraining.mockRejectedValue(Object.assign(new Error('400'), {
      isAxiosError: true, response: { data: { message } },
    }));
    await useStopTraining(refresh).stopTrainingJob('job1', 'Training');
    expect(prompt).toHaveBeenLastCalledWith(expect.objectContaining({ text: message }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
