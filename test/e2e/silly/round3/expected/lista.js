var licznik = 0;
function dodaj() {
    licznik++;
    var p = document.getElementById('licznik');
    p.innerHTML = licznik;
    console.log('dodano', licznik);
    if (licznik == 10) {
        window.alert('Dziesięć!');
    }
    var los = Math.floor(Math.random() * 10);
    return los
}
