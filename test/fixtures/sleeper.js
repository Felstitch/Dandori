// Test fixture: prints its pid and stays alive until killed (a process left running in a terminal).
console.log('CHILD=' + process.pid); setInterval(() => {}, 1000);
