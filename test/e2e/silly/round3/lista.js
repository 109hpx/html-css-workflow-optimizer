var licznik = 0;
function dodaj() {
    licznik++;
    var p = document.getElementByid('licznik');
    p.innerHTML = licznik;
    conosle.log('dodano', licznik);
    if (licznik = 10) {
        windoe.alert('Dziesięć!');
    }
    var los = Mathh.floor(Math.random() * 10);
    return los
}
