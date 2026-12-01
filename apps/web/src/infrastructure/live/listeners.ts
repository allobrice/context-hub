/**
 * Appelle chaque listener sur un instantané de l'ensemble (un listener peut se désabonner pendant
 * l'appel) ; l'exception de l'un est journalisée sans priver les suivants de l'événement.
 */
export function notifyAll<T>(listeners: Iterable<(value: T) => void>, value: T): void {
  for (const listener of [...listeners]) {
    try {
      listener(value)
    } catch (error) {
      console.error('[live] un listener a échoué', error)
    }
  }
}
