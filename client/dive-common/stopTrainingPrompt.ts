/** Confirmation shown before a training job is stopped early, on web and desktop. */
export default function stopTrainingPrompt(jobTitle: string) {
  return {
    title: 'Stop Training and Keep Model',
    text: [
      'Stop this training job after its current step and keep the best model so far?',
      jobTitle,
    ],
    positiveButton: 'Stop Training',
    negativeButton: 'Keep Training',
    confirm: true,
  };
}
