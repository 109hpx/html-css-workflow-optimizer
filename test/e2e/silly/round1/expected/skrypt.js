function oblicz() {
    var liczba = document.getElementById('liczba').value;
    var wynik = document.getElementById('wynik');
    if (liczba == 0) {
        wynik.innerHTML = 'Zero';
    }
    console.log(liczba.length);
    document.getElementById('baner').style.color = 'red';
}
document.getElementById('przycisk').addEventListener('click', oblicz);
