import { isAxiosError } from 'axios';
import stopTrainingPrompt from 'dive-common/stopTrainingPrompt';
import { usePrompt } from 'dive-common/vue-utilities/prompt-service';
import { stopTraining } from 'platform/web-girder/api';

/** Confirm, then ask a training job to stop and keep its best model. */
export default function useStopTraining(refresh: () => unknown) {
  const { prompt } = usePrompt();

  async function stopTrainingJob(jobId: string, title: string) {
    if (!await prompt(stopTrainingPrompt(title))) return;
    try {
      await stopTraining(jobId);
    } catch (err) {
      await prompt({
        title: 'Could Not Stop Training',
        text: isAxiosError(err) ? (err.response?.data?.message || err.message) : String(err),
        positiveButton: 'OK',
      });
    }
    // Also after a refusal: the job has usually ended, so its row is out of date
    await refresh();
  }

  return { stopTrainingJob };
}
