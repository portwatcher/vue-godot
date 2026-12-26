// Keeps one fast core busy until the input ends. With little to do, macOS lowers the clock and moves an app to the slow
// cores and back: the same change then takes twice as long in one process as in another, in every engine.
#include <pthread.h>
#include <unistd.h>

static void *spin(void *none) {
	pthread_set_qos_class_self_np(QOS_CLASS_USER_INTERACTIVE, 0);
	for (volatile unsigned long count = 0;; count++) {
	}
	return none;
}

int main(void) {
	pthread_t thread;
	pthread_create(&thread, NULL, spin, NULL);
	char byte;
	while (read(STDIN_FILENO, &byte, 1) > 0) {
	}
	return 0;
}
